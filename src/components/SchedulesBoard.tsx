import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import type { User } from 'firebase/auth';
import CircularChart from './CircularChart';
import LabelModal from './LabelModal';
import BoardNoteCard from './BoardNoteCard';
import { BLOCK_COLORS } from '../constants/colors';
import type { Schedule, TimeBlock } from '../types/schedule';
import {
  deleteSchedule,
  duplicateSchedule,
  getUserSchedules,
  saveSchedule,
  updateSchedule,
} from '../services/scheduleService';
import { calculateDuration, formatDuration, formatTo12Hour, sortTimeBlocks, validateTimeBlock } from '../utils/timeUtils';
import {
  CARD_H,
  CARD_W,
  GAP,
  MAX_ZOOM,
  MIN_ZOOM,
  NOTE_DEFAULT_H,
  NOTE_DEFAULT_W,
  NOTE_MIN_H,
  NOTE_MIN_W,
  NOTE_TINTS,
  boundsOf,
  compareSlots,
  fitRect,
  loadBoard,
  placeMissing,
  readingOrder,
  rectsIntersect,
  storeBoard,
  tidyLayout,
} from '../utils/boardLayout';
import type { BoardNote, Layout, NoteColor, NoteSize, Position, Rect, View } from '../utils/boardLayout';
import { useAppearance, displayColor } from '../theme/appearance';

const ANIMATION_MS = 450;
const EASE = 'cubic-bezier(.22,.8,.24,1)';
const AUTOSAVE_MS = 600;
const MAX_COMPARE = 4;
// Pixels a pointer must travel before a press becomes a drag
const DRAG_THRESHOLD = 5;
// Dial size inside a card, in board units
const CARD_CHART_SIZE = 280;
// The svg adds label margins around the dial (about 17% of its width)
const CHART_CANVAS_RATIO = 1.17;

interface SchedulesBoardProps {
  user: User;
  schedules: Schedule[];
  currentScheduleId: string | null;
  /** Blocks of the schedule open in the editor, so unsaved edits show on its card */
  currentTimeBlocks: TimeBlock[];
  onSchedulesChange: (schedules: Schedule[]) => void;
  /** Blocks edited on the board; saved automatically */
  onBlocksChange: (scheduleId: string, blocks: TimeBlock[]) => void;
  onRenamed: (scheduleId: string, name: string) => void;
  onDeleted: (scheduleId: string, remaining: Schedule[]) => void;
  onClose: () => void;
}

type Drag =
  | { type: 'pan'; startX: number; startY: number; panX: number; panY: number; moved: boolean }
  | { type: 'marquee'; startX: number; startY: number; base: string[] }
  | { type: 'items'; startX: number; startY: number; cards: Layout; notes: Layout }
  | { type: 'resize'; noteId: string; startX: number; startY: number; w: number; h: number };

/** A block being carried from one card to drop on another */
type Carry = { sourceId: string; block: TimeBlock; startX: number; startY: number; x: number; y: number; active: boolean; overId: string | null };

type EditTarget = { scheduleId: string; block?: TimeBlock; pending?: { startTime: string; endTime: string } };

type ChartHandlers = {
  onBlockCreated: (startTime: string, endTime: string) => void;
  onBlockClick: (block: TimeBlock) => void;
  onBlockChanged: (block: TimeBlock) => void;
};

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

const noop = () => {};

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement && (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable);

const modalOpen = () => !!document.querySelector('.ReactModal__Overlay');

interface CardChartProps {
  timeBlocks: TimeBlock[];
  editable: boolean;
  /** Zoomed in: draw the dial at its on-screen size with the full desktop layout */
  screenScale?: number;
  /** Zoomed in: the card body's size in board units, so the dial can fill it */
  fitBox?: { w: number; h: number };
  handlers?: ChartHandlers;
}

// Memoized so panning and dragging don't re-layout every dial
const CardChart = memo(function CardChart({ timeBlocks, editable, screenScale, fitBox, handlers }: CardChartProps) {
  // The svg keeps its card-sized box either way; a bigger preview size just means more viewBox
  // units, so text and ticks come out at normal screen size instead of being blown up.
  const size = screenScale
    ? Math.round((Math.min(fitBox?.w ?? CARD_CHART_SIZE, fitBox?.h ?? CARD_CHART_SIZE) * screenScale) / CHART_CANVAS_RATIO)
    : CARD_CHART_SIZE;
  return (
    <CircularChart
      timeBlocks={timeBlocks}
      onBlockCreated={editable && handlers ? handlers.onBlockCreated : noop}
      onBlockClick={editable && handlers ? handlers.onBlockClick : noop}
      onBlockChanged={editable && handlers ? handlers.onBlockChanged : noop}
      readOnly={!editable}
      previewSize={size}
      detailed={!!screenScale}
      showHint={false}
    />
  );
});

const Icon = ({ d, size = 12, width = 2 }: { d: string; size?: number; width?: number }) => (
  <svg width={size} height={size} fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={width} d={d} />
  </svg>
);

const ICONS = {
  back: 'M10 19l-7-7m0 0l7-7m-7 7h18',
  fit: 'M4 8V4m0 0h4M4 4l5 5m11-1V4m0 0h-4m4 0l-5 5M4 16v4m0 0h4m-4 0l5-5m11 5l-5-5m5 5v-4m0 4h-4',
  tidy: 'M4 6a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2V6zm10 0a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2V6zM4 16a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2v-2zm10 0a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2v-2z',
  plus: 'M12 4v16m8-8H4',
  minus: 'M20 12H4',
  note: 'M7 8h10M7 12h6m-9 8l3-3h11a2 2 0 002-2V6a2 2 0 00-2-2H5a2 2 0 00-2 2v14z',
  edit: 'M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0zM10 7v6m3-3H7',
  duplicate: 'M8 7v8a2 2 0 002 2h6M8 7V5a2 2 0 012-2h4.586a1 1 0 01.707.293l4.414 4.414a1 1 0 01.293.707V15a2 2 0 01-2 2h-2M8 7H6a2 2 0 00-2 2v10a2 2 0 002 2h8a2 2 0 002-2v-2',
  compare: 'M9 17V7m0 10a2 2 0 01-2 2H5a2 2 0 01-2-2V7a2 2 0 012-2h2a2 2 0 012 2m0 10a2 2 0 002 2h2a2 2 0 002-2M9 7a2 2 0 012-2h2a2 2 0 012 2m0 10V7m0 10a2 2 0 002 2h2a2 2 0 002-2V7a2 2 0 00-2-2h-2a2 2 0 00-2 2',
  trash: 'M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16',
  x: 'M6 18L18 6M6 6l12 12',
  check: 'M5 13l4 4L19 7',
  prev: 'M15 18l-6-6 6-6',
  next: 'M9 18l6-6-6-6',
};

export default function SchedulesBoard({
  user,
  schedules,
  currentScheduleId,
  currentTimeBlocks,
  onSchedulesChange,
  onBlocksChange,
  onRenamed,
  onDeleted,
  onClose,
}: SchedulesBoardProps) {
  const { palette } = useAppearance();
  const viewportRef = useRef<HTMLDivElement>(null);
  const [initialBoard] = useState(() => loadBoard(user.uid));
  const [layout, setLayout] = useState<Layout>(() => placeMissing(schedules, initialBoard.cards));
  const [notes, setNotes] = useState<BoardNote[]>(initialBoard.notes);
  const [view, setView] = useState<View>({ zoom: 0.9, panX: 0, panY: 0 });
  const [animate, setAnimate] = useState(false);
  // Cards and notes share one selection (ids never collide: notes are prefixed)
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  // Zoomed in on one card (edit) or several side by side (compare)
  const [zoomIds, setZoomIds] = useState<string[]>([]);
  const [slots, setSlots] = useState<Layout | null>(null);
  const [focusZoom, setFocusZoom] = useState(1);
  const [nameDrafts, setNameDrafts] = useState<Record<string, string>>({});
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{ text: string; tone: 'error' | 'info' } | null>(null);
  const [renameFocusId, setRenameFocusId] = useState<string | null>(null);
  const [noteFocusId, setNoteFocusId] = useState<string | null>(null);
  const [marquee, setMarquee] = useState<Rect | null>(null);
  const [carry, setCarry] = useState<Carry | null>(null);
  const [editTarget, setEditTarget] = useState<EditTarget | null>(null);
  const [saveStatus, setSaveStatus] = useState<'saving' | 'saved' | 'error' | null>(null);
  const pendingSavesRef = useRef(new Map<string, TimeBlock[]>());
  const saveTimerRef = useRef<number | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const carryRef = useRef<Carry | null>(null);
  // Set for one tick after a carry ends, so the click that follows the drop isn't treated as a click
  const justCarriedRef = useRef(false);
  // While a block is carried out of its own zoomed-in card, ignore that card's own "moved" result
  const suppressChangeRef = useRef<string | null>(null);
  const viewRef = useRef(view);
  viewRef.current = view;

  const isZoomed = zoomIds.length > 0;
  const singleFocusId = zoomIds.length === 1 ? zoomIds[0] : null;
  const isComparing = zoomIds.length > 1;
  const scheduleIds = useMemo(() => schedules.map((s) => s.id), [schedules]);
  const findSchedule = (id: string) => schedules.find((s) => s.id === id) ?? null;
  const positionOf = (id: string): Position | undefined => slots?.[id] ?? layout[id];

  // ─── Persistence and data refresh ────────────────────────────────────────────
  useEffect(() => {
    setLayout((previous) => placeMissing(schedules, previous));
  }, [schedules]);

  useEffect(() => {
    storeBoard(user.uid, { cards: layout, notes });
  }, [layout, notes, user.uid]);

  // Pick up changes saved in the editor since the list was last fetched
  useEffect(() => {
    let cancelled = false;
    getUserSchedules(user.uid)
      .then((fresh) => { if (!cancelled) onSchedulesChange(fresh); })
      .catch(() => { /* keep the list we already have */ });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user.uid]);

  useEffect(() => {
    if (!toast) return;
    const timeout = window.setTimeout(() => setToast(null), 4000);
    return () => window.clearTimeout(timeout);
  }, [toast]);

  const showError = (text: string) => setToast({ text, tone: 'error' });
  const reportError = (error: unknown, fallback: string) => {
    console.error(fallback, error);
    showError(error instanceof Error && error.message.includes('Maximum 10 schedules') ? error.message : fallback);
  };

  // ─── View helpers ────────────────────────────────────────────────────────────
  const viewportSize = () => {
    const el = viewportRef.current;
    return { w: el?.clientWidth || window.innerWidth, h: el?.clientHeight || window.innerHeight };
  };

  const toWorld = (clientX: number, clientY: number): Position => {
    const rect = viewportRef.current?.getBoundingClientRect();
    const current = viewRef.current;
    return {
      x: (clientX - (rect?.left ?? 0) - current.panX) / current.zoom,
      y: (clientY - (rect?.top ?? 0) - current.panY) / current.zoom,
    };
  };

  const fitAll = useCallback((withAnimation: boolean, cards: Layout = layout, list: string[] = scheduleIds, boardNotes: BoardNote[] = notes) => {
    const rects: Rect[] = [
      ...list.filter((id) => cards[id]).map((id) => ({ x: cards[id].x, y: cards[id].y, w: CARD_W, h: CARD_H })),
      ...boardNotes.map((n) => ({ x: n.x, y: n.y, w: n.w, h: n.h })),
    ];
    const box = boundsOf(rects);
    const { w, h } = viewportSize();
    setAnimate(withAnimation && !prefersReducedMotion());
    if (!box) {
      setView({ zoom: 1, panX: 0, panY: 0 });
      return;
    }
    const padX = w < 640 ? 16 : 60;
    setView(fitRect(box, { x: padX, y: 64, w: w - padX * 2, h: h - 64 - 72 }, 1.1));
  }, [layout, scheduleIds, notes]);

  useLayoutEffect(() => {
    fitAll(false);
    // Fit once on open; later changes keep the user's view
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const zoomAround = (factor: number, cx?: number, cy?: number, withAnimation = true) => {
    const { w, h } = viewportSize();
    const current = viewRef.current;
    const originX = cx ?? w / 2;
    const originY = cy ?? h / 2;
    const zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM * 2, current.zoom * factor));
    setAnimate(withAnimation && !prefersReducedMotion());
    setView({
      zoom,
      panX: originX - (originX - current.panX) * (zoom / current.zoom),
      panY: originY - (originY - current.panY) * (zoom / current.zoom),
    });
  };

  // Wheel: scroll pans, pinch / Ctrl+scroll zooms, zoomed in or not. Native listener so preventDefault works.
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      if (modalOpen()) return;
      event.preventDefault();
      const current = viewRef.current;
      setAnimate(false);
      if (event.ctrlKey || event.metaKey) {
        const rect = el.getBoundingClientRect();
        const zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM * 2, current.zoom * Math.exp(-event.deltaY * 0.01)));
        const cx = event.clientX - rect.left;
        const cy = event.clientY - rect.top;
        setView({ zoom, panX: cx - (cx - current.panX) * (zoom / current.zoom), panY: cy - (cy - current.panY) * (zoom / current.zoom) });
      } else {
        setView({ ...current, panX: current.panX - event.deltaX, panY: current.panY - event.deltaY });
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  // Zoomed in and the user zooms further: redraw the dials sharp once zooming settles
  useEffect(() => {
    if (!isZoomed) return;
    const timeout = window.setTimeout(() => setFocusZoom(view.zoom), 250);
    return () => window.clearTimeout(timeout);
  }, [view.zoom, isZoomed]);

  // ─── Blocks: editing and autosave ────────────────────────────────────────────
  const flushSave = useCallback(async () => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const pending = [...pendingSavesRef.current.entries()];
    if (pending.length === 0) return;
    pendingSavesRef.current.clear();
    setSaveStatus('saving');
    try {
      await Promise.all(pending.map(([id, blocks]) => updateSchedule(id, user.uid, { timeBlocks: blocks })));
      // Newer edits may have queued while these saved
      setSaveStatus(pendingSavesRef.current.size ? 'saving' : 'saved');
    } catch (error) {
      console.error('Could not save the schedule', error);
      setSaveStatus('error');
    }
  }, [user.uid]);

  // Save anything still queued when the board closes
  useEffect(() => () => { void flushSave(); }, [flushSave]);

  const blocksOf = (id: string): TimeBlock[] => {
    if (id === currentScheduleId) return currentTimeBlocks;
    return findSchedule(id)?.timeBlocks ?? [];
  };

  const changeBlocks = (id: string, blocks: TimeBlock[]) => {
    onBlocksChange(id, blocks);
    pendingSavesRef.current.set(id, blocks);
    setSaveStatus('saving');
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => { void flushSave(); }, AUTOSAVE_MS);
  };

  const handleBlockCreated = (id: string, startTime: string, endTime: string) => {
    const validation = validateTimeBlock({ startTime, endTime }, blocksOf(id));
    if (!validation.valid) {
      showError(validation.message ?? 'That block overlaps another one');
      return;
    }
    setEditTarget({ scheduleId: id, pending: { startTime, endTime } });
  };

  const handleBlockChanged = (id: string, updated: TimeBlock) => {
    if (suppressChangeRef.current === updated.id) return;
    const blocks = blocksOf(id);
    if (!validateTimeBlock(updated, blocks, updated.id).valid) return;
    changeBlocks(id, sortTimeBlocks(blocks.map((b) => (b.id === updated.id ? updated : b))));
  };

  // Stable per-card handlers for the memoized charts; they always call the latest logic
  const chartLogicRef = useRef({ handleBlockCreated, handleBlockChanged });
  chartLogicRef.current = { handleBlockCreated, handleBlockChanged };
  const handlersCacheRef = useRef(new Map<string, ChartHandlers>());
  const handlersFor = (id: string): ChartHandlers => {
    let handlers = handlersCacheRef.current.get(id);
    if (!handlers) {
      handlers = {
        onBlockCreated: (startTime, endTime) => chartLogicRef.current.handleBlockCreated(id, startTime, endTime),
        onBlockClick: (block) => setEditTarget({ scheduleId: id, block }),
        onBlockChanged: (block) => chartLogicRef.current.handleBlockChanged(id, block),
      };
      handlersCacheRef.current.set(id, handlers);
    }
    return handlers;
  };

  const handleSaveBlock = (label: string, color: string, startTime: string, endTime: string) => {
    if (!editTarget) return;
    const { scheduleId, block, pending } = editTarget;
    const blocks = blocksOf(scheduleId);
    const validation = validateTimeBlock({ startTime, endTime }, blocks, block?.id);
    if (!validation.valid) return validation.message;
    if (block) {
      changeBlocks(scheduleId, sortTimeBlocks(blocks.map((b) => (b.id === block.id ? { ...b, label, color, startTime, endTime } : b))));
    } else if (pending) {
      changeBlocks(scheduleId, sortTimeBlocks([...blocks, { id: crypto.randomUUID(), startTime, endTime, label, color, order: blocks.length }]));
    }
    setEditTarget(null);
  };

  const handleDeleteBlock = () => {
    if (!editTarget?.block) return;
    const { scheduleId, block } = editTarget;
    changeBlocks(scheduleId, blocksOf(scheduleId).filter((b) => b.id !== block.id));
    setEditTarget(null);
  };

  const copyBlockTo = (block: TimeBlock, targetId: string) => {
    const target = findSchedule(targetId);
    if (!target) return;
    const blocks = blocksOf(targetId);
    const validation = validateTimeBlock(block, blocks);
    if (!validation.valid) {
      showError(`${block.label} overlaps a block in ${target.name}`);
      return;
    }
    changeBlocks(targetId, sortTimeBlocks([...blocks, { ...block, id: crypto.randomUUID(), order: blocks.length }]));
    setToast({ text: `Copied ${block.label} to ${target.name}`, tone: 'info' });
  };

  // ─── Zooming in: one card to edit, or several to compare ─────────────────────
  const zoomTo = (ids: string[], compare: boolean) => {
    if (ids.length === 0) return;
    if (isZoomed) void flushSave();
    const nextSlots = compare ? compareSlots(ids, layout) : null;
    const rects = ids
      .map((id) => nextSlots?.[id] ?? layout[id])
      .filter(Boolean)
      .map((p) => ({ x: p.x, y: p.y, w: CARD_W, h: CARD_H }));
    const box = boundsOf(rects);
    if (!box) return;
    const { w, h } = viewportSize();
    const top = 56; // clear of the top pill
    // Leave room for the previous / next arrows when editing one card on a wider screen
    const side = !compare && w >= 640 && schedules.length > 1 ? 80 : 16;
    const target = fitRect(box, { x: side, y: top, w: w - side * 2, h: h - top - 16 }, 2.4);
    setEditTarget(null);
    setSlots(nextSlots);
    setZoomIds(ids);
    setSelectedIds(ids);
    setConfirmingDelete(false);
    setSaveStatus(null);
    setFocusZoom(target.zoom);
    setAnimate(!prefersReducedMotion());
    setView(target);
  };

  const focusSchedule = (id: string) => {
    if (id !== singleFocusId) zoomTo([id], false);
  };

  const zoomOut = () => {
    if (!isZoomed) return;
    void flushSave();
    setZoomIds([]);
    setSlots(null);
    setEditTarget(null);
    fitAll(true);
  };

  const order = useMemo(() => readingOrder(scheduleIds, layout), [scheduleIds, layout]);

  /** Previous / next card in reading order, wrapping around */
  const stepFocus = (direction: 1 | -1) => {
    if (!singleFocusId || order.length < 2) return;
    const index = order.indexOf(singleFocusId);
    focusSchedule(order[(index + direction + order.length) % order.length]);
  };

  /** Nearest card above (-1) or below (1) the focused one, wherever it sits on the board */
  const stepFocusVertical = (direction: 1 | -1) => {
    const from = singleFocusId ? layout[singleFocusId] : undefined;
    if (!from) return;
    let best: { id: string; score: number } | null = null;
    for (const id of order) {
      if (id === singleFocusId) continue;
      const dy = (layout[id].y - from.y) * direction;
      if (dy < CARD_H / 2) continue;
      // Favour cards straight above/below over ones far to the side
      const score = dy + Math.abs(layout[id].x - from.x) * 2;
      if (!best || score < best.score) best = { id, score };
    }
    if (best) focusSchedule(best.id);
  };

  // ─── Selection ───────────────────────────────────────────────────────────────
  const select = (ids: string[]) => {
    setSelectedIds(ids);
    setConfirmingDelete(false);
  };

  const toggleSelected = (id: string) =>
    select(selectedIds.includes(id) ? selectedIds.filter((x) => x !== id) : [...selectedIds, id]);

  const selectedSchedules = schedules.filter((s) => selectedIds.includes(s.id));
  const selectedNotes = notes.filter((n) => selectedIds.includes(n.id));

  // ─── Keyboard ────────────────────────────────────────────────────────────────
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (isTyping(event.target) || modalOpen()) return;
      const plain = !event.metaKey && !event.ctrlKey && !event.altKey;
      if (isZoomed) {
        const actions: Record<string, () => void> = {
          Escape: zoomOut,
          ...(singleFocusId && {
            ArrowLeft: () => stepFocus(-1),
            ArrowRight: () => stepFocus(1),
            ArrowUp: () => stepFocusVertical(-1),
            ArrowDown: () => stepFocusVertical(1),
          }),
        };
        const action = actions[event.key];
        if (action && plain) {
          event.preventDefault();
          action();
        }
        return;
      }
      if (event.key === 'Escape' && selectedIds.length) {
        select([]);
      } else if ((event.key === 'Delete' || event.key === 'Backspace') && selectedIds.length && plain) {
        event.preventDefault();
        setConfirmingDelete(true);
      } else if (event.key.toLowerCase() === 'a' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        select([...scheduleIds, ...notes.map((n) => n.id)]);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  // ─── Pointer: background (pan, marquee, click out) ───────────────────────────
  const onViewportPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    if (event.shiftKey && !isZoomed) {
      dragRef.current = { type: 'marquee', startX: event.clientX, startY: event.clientY, base: selectedIds };
      return;
    }
    const current = viewRef.current;
    dragRef.current = { type: 'pan', startX: event.clientX, startY: event.clientY, panX: current.panX, panY: current.panY, moved: false };
  };

  const onViewportPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (drag?.type === 'pan') {
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      if (!drag.moved && Math.abs(dx) + Math.abs(dy) <= DRAG_THRESHOLD) return;
      drag.moved = true;
      setAnimate(false);
      setView((current) => ({ ...current, panX: drag.panX + dx, panY: drag.panY + dy }));
    } else if (drag?.type === 'marquee') {
      const rect = viewportRef.current?.getBoundingClientRect();
      const left = Math.min(drag.startX, event.clientX) - (rect?.left ?? 0);
      const top = Math.min(drag.startY, event.clientY) - (rect?.top ?? 0);
      const screenRect = { x: left, y: top, w: Math.abs(event.clientX - drag.startX), h: Math.abs(event.clientY - drag.startY) };
      setMarquee(screenRect);
      const a = toWorld(Math.min(drag.startX, event.clientX), Math.min(drag.startY, event.clientY));
      const b = toWorld(Math.max(drag.startX, event.clientX), Math.max(drag.startY, event.clientY));
      const worldRect = { x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y };
      const hits = [
        ...scheduleIds.filter((id) => layout[id] && rectsIntersect(worldRect, { ...layout[id], w: CARD_W, h: CARD_H })),
        ...notes.filter((n) => rectsIntersect(worldRect, n)).map((n) => n.id),
      ];
      setSelectedIds([...new Set([...drag.base, ...hits])]);
    }
  };

  const onViewportPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (drag?.type !== 'pan' && drag?.type !== 'marquee') return;
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    if (drag.type === 'marquee') {
      setMarquee(null);
      setConfirmingDelete(false);
    } else if (!drag.moved) {
      // A plain click on the background: zoom back out, or clear the selection
      if (isZoomed) zoomOut();
      else select([]);
    }
  };

  // ─── Pointer: moving cards and notes (as a group when several are selected) ──
  const startItemsDrag = (event: ReactPointerEvent<HTMLElement>, ids: string[]) => {
    const cards: Layout = {};
    const noteOrigins: Layout = {};
    for (const id of ids) {
      if (layout[id]) cards[id] = layout[id];
      const note = notes.find((n) => n.id === id);
      if (note) noteOrigins[id] = { x: note.x, y: note.y };
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { type: 'items', startX: event.clientX, startY: event.clientY, cards, notes: noteOrigins };
  };

  const onItemsPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (drag?.type === 'items') {
      const zoom = viewRef.current.zoom;
      const dx = (event.clientX - drag.startX) / zoom;
      const dy = (event.clientY - drag.startY) / zoom;
      setAnimate(false);
      setLayout((current) => {
        const next = { ...current };
        for (const [id, origin] of Object.entries(drag.cards)) next[id] = { x: Math.round(origin.x + dx), y: Math.round(origin.y + dy) };
        return next;
      });
      if (Object.keys(drag.notes).length) {
        setNotes((current) => current.map((n) => (drag.notes[n.id] ? { ...n, x: Math.round(drag.notes[n.id].x + dx), y: Math.round(drag.notes[n.id].y + dy) } : n)));
      }
    } else if (drag?.type === 'resize') {
      const zoom = viewRef.current.zoom;
      const w = Math.max(NOTE_MIN_W, Math.round(drag.w + (event.clientX - drag.startX) / zoom));
      const h = Math.max(NOTE_MIN_H, Math.round(drag.h + (event.clientY - drag.startY) / zoom));
      setNotes((current) => current.map((n) => (n.id === drag.noteId ? { ...n, w, h } : n)));
    }
  };

  const onItemsPointerUp = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (drag?.type !== 'items' && drag?.type !== 'resize') return;
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };

  /** The group a press on `id` should move: the selection if it's part of it, else just it */
  const groupFor = (id: string, additive: boolean) =>
    selectedIds.includes(id) ? selectedIds : additive ? [...selectedIds, id] : [id];

  const onCardPointerDown = (event: ReactPointerEvent<HTMLElement>, id: string) => {
    event.stopPropagation();
    if (event.button !== 0) return;
    // Zoomed in, a click on a faded neighbour moves to it (see onClick), so a drag can still carry its blocks
    if (isZoomed) return;
    const additive = event.shiftKey || event.metaKey || event.ctrlKey;
    if (additive) toggleSelected(id);
    else if (!selectedIds.includes(id)) select([id]);
  };

  const onHeaderPointerDown = (event: ReactPointerEvent<HTMLDivElement>, id: string) => {
    if (isZoomed || event.button !== 0 || (event.target as HTMLElement).tagName === 'INPUT') return;
    startItemsDrag(event, groupFor(id, event.shiftKey || event.metaKey || event.ctrlKey));
  };

  const onNotePointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>, noteId: string) => {
    event.stopPropagation();
    if (event.button !== 0 || isZoomed) return;
    const additive = event.shiftKey || event.metaKey || event.ctrlKey;
    if (additive) toggleSelected(noteId);
    else if (!selectedIds.includes(noteId)) select([noteId]);
    if ((event.target as HTMLElement).tagName === 'TEXTAREA') return;
    startItemsDrag(event, groupFor(noteId, additive));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isZoomed, selectedIds, layout, notes]);

  const onNoteResizeStart = useCallback((event: ReactPointerEvent<HTMLDivElement>, noteId: string) => {
    event.stopPropagation();
    const note = notes.find((n) => n.id === noteId);
    if (!note || event.button !== 0) return;
    select([noteId]);
    // Capture on the note itself so its move/up handlers see the drag
    const noteEl = (event.currentTarget.parentElement ?? event.currentTarget) as HTMLElement;
    noteEl.setPointerCapture(event.pointerId);
    dragRef.current = { type: 'resize', noteId, startX: event.clientX, startY: event.clientY, w: note.w, h: note.h };
  }, [notes]);

  const onNoteTextChange = useCallback((noteId: string, text: string) => {
    setNotes((current) => current.map((n) => (n.id === noteId ? { ...n, text } : n)));
  }, []);

  const clearNoteFocus = useCallback(() => setNoteFocusId(null), []);

  // ─── Pointer: carrying a block from one card to another ──────────────────────
  // Capture phase, so it sees the press even when the dial handles it (zoomed-in drags)
  const onBoardPointerDownCapture = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const target = event.target as Element;
    const blockEl = target.closest?.('[data-block-id]');
    const cardEl = target.closest?.('[data-schedule-card]');
    if (!blockEl || !cardEl) return;
    const sourceId = cardEl.getAttribute('data-schedule-card') ?? '';
    const block = blocksOf(sourceId).find((b) => b.id === blockEl.getAttribute('data-block-id'));
    if (!block) return;
    carryRef.current = { sourceId, block, startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY, active: false, overId: null };
  };

  useEffect(() => {
    const cardUnder = (x: number, y: number) =>
      document.elementFromPoint(x, y)?.closest('[data-schedule-card]')?.getAttribute('data-schedule-card') ?? null;

    const onMove = (event: PointerEvent) => {
      const current = carryRef.current;
      if (!current) return;
      const moved = Math.hypot(event.clientX - current.startX, event.clientY - current.startY) > DRAG_THRESHOLD;
      const under = cardUnder(event.clientX, event.clientY);
      const sourceEditable = zoomIds.includes(current.sourceId);
      // On an editable dial a drag first moves the block around its own ring; it only
      // becomes a carry once it leaves that card. On read-only cards any drag carries.
      const active = moved && (!sourceEditable || under !== current.sourceId);
      suppressChangeRef.current = active && sourceEditable ? current.block.id : null;
      const next = { ...current, x: event.clientX, y: event.clientY, active, overId: under && under !== current.sourceId ? under : null };
      carryRef.current = next;
      setCarry(active ? next : null);
    };

    const onUp = () => {
      const current = carryRef.current;
      carryRef.current = null;
      setCarry(null);
      if (current?.active) {
        justCarriedRef.current = true;
        window.setTimeout(() => { justCarriedRef.current = false; }, 0);
        if (current.overId) copyBlockTo(current.block, current.overId);
      }
      // The dial's own pointerup already ran (and was ignored); stop ignoring after this tick
      window.setTimeout(() => { suppressChangeRef.current = null; }, 0);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  });

  // ─── Schedule and note actions ───────────────────────────────────────────────
  const commitRename = async (schedule: Schedule) => {
    const draft = nameDrafts[schedule.id];
    setNameDrafts((drafts) => {
      const next = { ...drafts };
      delete next[schedule.id];
      return next;
    });
    if (draft === undefined) return;
    const name = draft.trim();
    if (!name || name === schedule.name) return;
    onSchedulesChange(schedules.map((s) => (s.id === schedule.id ? { ...s, name } : s)));
    onRenamed(schedule.id, name);
    try {
      await updateSchedule(schedule.id, user.uid, { name });
    } catch (error) {
      onSchedulesChange(schedules);
      onRenamed(schedule.id, schedule.name);
      reportError(error, 'Could not rename the schedule');
    }
  };

  const addSchedules = async (create: () => Promise<string>, nearId?: string) => {
    if (busy) return null;
    setBusy(true);
    try {
      const newId = await create();
      const fresh = await getUserSchedules(user.uid);
      const anchor = nearId ? layout[nearId] : undefined;
      let next = placeMissing(fresh, layout);
      if (anchor) {
        // Put a copy next to its original when that spot is free
        const spot = { x: anchor.x + CARD_W + GAP, y: anchor.y };
        const taken = Object.entries(next).some(([id, p]) => id !== newId && Math.abs(p.x - spot.x) < CARD_W && Math.abs(p.y - spot.y) < CARD_H);
        if (!taken) next = { ...next, [newId]: spot };
      }
      setLayout(next);
      onSchedulesChange(fresh);
      select([newId]);
      fitAll(true, next, fresh.map((s) => s.id));
      return newId;
    } catch (error) {
      reportError(error, 'Could not create the schedule');
      return null;
    } finally {
      setBusy(false);
    }
  };

  const handleNewSchedule = async () => {
    const newId = await addSchedules(() => saveSchedule(user.uid, { name: 'New schedule', timeBlocks: [], isDefault: false }));
    if (newId) setRenameFocusId(newId);
  };

  const handleDuplicate = (schedule: Schedule) =>
    addSchedules(() => duplicateSchedule(schedule.id, user.uid, `${schedule.name} copy`), schedule.id);

  const handleNewNote = () => {
    const { w, h } = viewportSize();
    const center = toWorld(w / 2, h / 2);
    const note: BoardNote = {
      id: `note-${crypto.randomUUID()}`,
      x: Math.round(center.x - NOTE_DEFAULT_W / 2),
      y: Math.round(center.y - NOTE_DEFAULT_H / 2),
      w: NOTE_DEFAULT_W,
      h: NOTE_DEFAULT_H,
      text: '',
      color: 'yellow',
      size: 's',
    };
    setNotes((current) => [...current, note]);
    select([note.id]);
    setNoteFocusId(note.id);
  };

  const updateSelectedNotes = (changes: Partial<Pick<BoardNote, 'color' | 'size'>>) =>
    setNotes((current) => current.map((n) => (selectedIds.includes(n.id) ? { ...n, ...changes } : n)));

  const handleDeleteSelected = async () => {
    if (busy) return;
    const noteIds = new Set(selectedNotes.map((n) => n.id));
    const targets = selectedSchedules;
    setNotes((current) => current.filter((n) => !noteIds.has(n.id)));
    if (targets.length === 0) {
      select([]);
      return;
    }
    setBusy(true);
    const results = await Promise.allSettled(targets.map((s) => deleteSchedule(s.id, user.uid)));
    const deleted = new Set(targets.filter((_, i) => results[i].status === 'fulfilled').map((s) => s.id));
    const remaining = schedules.filter((s) => !deleted.has(s.id));
    setLayout((current) => {
      const next = { ...current };
      for (const id of deleted) delete next[id];
      return next;
    });
    onSchedulesChange(remaining);
    for (const id of deleted) onDeleted(id, remaining);
    select(selectedIds.filter((id) => !deleted.has(id) && !noteIds.has(id)));
    if (deleted.size < targets.length) showError(`Could not delete ${targets.length - deleted.size} of the schedules`);
    setBusy(false);
  };

  const handleTidy = () => {
    const next = tidyLayout(schedules);
    setAnimate(!prefersReducedMotion());
    setLayout(next);
    fitAll(true, next);
  };

  const onCardKeyDown = (event: ReactKeyboardEvent<HTMLElement>, id: string) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      focusSchedule(id);
    }
  };

  // ─── Render ──────────────────────────────────────────────────────────────────
  const transition = animate ? `transform ${ANIMATION_MS}ms ${EASE}` : 'none';
  const cardTransition = animate ? `left ${ANIMATION_MS}ms ${EASE}, top ${ANIMATION_MS}ms ${EASE}, opacity 300ms ease` : 'opacity 300ms ease';
  const dotSpacing = (() => {
    let size = 28 * view.zoom;
    while (size < 14) size *= 2;
    while (size > 56) size /= 2;
    return size;
  })();
  // Zoomed in, a card's frame is drawn at normal screen size (sizes divided by the zoom) so the
  // dial gets the room instead of a giant title. Never larger than normal when zoomed out.
  const frameScale = Math.min(1, 1 / focusZoom);
  const detailScale = focusZoom >= 1 ? focusZoom : undefined;
  const zoomedBodyBox = useMemo(() => {
    const k = Math.min(1, 1 / focusZoom);
    return { w: CARD_W - 42 * k, h: CARD_H - 75 * k };
  }, [focusZoom]);

  const pillClass = 'flex items-center rounded-full shadow-sm';
  const pillStyle = { height: 32, padding: '0 6px', background: 'var(--surface)', border: '1px solid var(--border)' };
  const pillButton = 'border-none shadow-none rounded-full h-6 px-2.5 py-0 text-xs font-medium flex items-center gap-1.5 whitespace-nowrap bg-transparent hover:bg-black/5 dark:hover:bg-white/10';
  const divider = <span style={{ width: 1, height: 16, margin: '0 4px', flexShrink: 0, background: 'var(--border)' }} />;
  const barButton = `${pillButton} h-7 text-[13px] disabled:opacity-50`;

  const singleSchedule = selectedSchedules.length === 1 && selectedNotes.length === 0 ? selectedSchedules[0] : null;
  const singleNote = selectedNotes.length === 1 && selectedSchedules.length === 0 ? selectedNotes[0] : null;
  const canCompare = selectedSchedules.length >= 2 && selectedSchedules.length <= MAX_COMPARE;
  const editSchedule = editTarget ? findSchedule(editTarget.scheduleId) : null;

  let hint: string | null = null;
  if (isComparing) hint = 'Edit any of them · Drag a block from one to another to copy it · Esc to put them back';
  else if (singleFocusId) hint = 'Drag on the ring to add a block · Drag a block onto another card to copy it · ← → switch schedules · Esc to zoom out';
  else if (selectedIds.length === 0 && schedules.length > 0) hint = 'Double-click a card to edit it · Shift-drag to select several · Drag a block onto another card to copy it';

  const deleteConfirm = (label: string): ReactNode => (
    // Inline ✕ / ✓ instead of a browser confirm dialog
    <span className="flex items-center gap-1.5">
      <span className="text-[13px] font-medium whitespace-nowrap" style={{ color: 'var(--text-primary)' }}>{label}</span>
      <button
        type="button"
        onClick={() => setConfirmingDelete(false)}
        aria-label="Cancel delete"
        className="w-7 h-7 p-0 flex items-center justify-center rounded-full border-none shadow-none bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700"
      >
        <Icon d={ICONS.x} size={11} width={3} />
      </button>
      <button
        type="button"
        onClick={handleDeleteSelected}
        disabled={busy}
        aria-label="Confirm delete"
        className="w-7 h-7 p-0 flex items-center justify-center rounded-full border-none shadow-none bg-red-600 hover:bg-red-700 text-white disabled:opacity-50"
      >
        <Icon d={ICONS.check} size={11} width={3} />
      </button>
    </span>
  );

  const deleteButton = (
    <button
      type="button"
      onClick={() => setConfirmingDelete(true)}
      aria-label="Delete"
      title="Delete"
      className="w-7 h-7 p-0 flex items-center justify-center rounded-full border-none shadow-none bg-transparent text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40"
    >
      <Icon d={ICONS.trash} size={14} />
    </button>
  );

  return (
    <div className="absolute inset-0 z-30" style={{ background: 'var(--page-bg)' }} onPointerDownCapture={onBoardPointerDownCapture}>
      {/* Pan / zoom viewport */}
      <div
        ref={viewportRef}
        className="absolute inset-0 overflow-hidden"
        onPointerDown={onViewportPointerDown}
        onPointerMove={onViewportPointerMove}
        onPointerUp={onViewportPointerUp}
        onPointerCancel={onViewportPointerUp}
        style={{
          touchAction: 'none',
          cursor: 'grab',
          backgroundImage: 'radial-gradient(circle, var(--canvas-dot) 1.2px, transparent 1.4px)',
          backgroundSize: `${dotSpacing}px ${dotSpacing}px`,
          backgroundPosition: `${view.panX}px ${view.panY}px`,
          transition: animate ? `background-position ${ANIMATION_MS}ms ${EASE}, background-size ${ANIMATION_MS}ms ${EASE}` : 'none',
        }}
      >
        <div
          className="absolute left-0 top-0"
          style={{ width: 0, height: 0, transformOrigin: '0 0', transform: `translate(${view.panX}px, ${view.panY}px) scale(${view.zoom})`, transition }}
        >
          {schedules.map((schedule) => {
            const position = positionOf(schedule.id);
            if (!position) return null;
            const isCurrent = schedule.id === currentScheduleId;
            const blocks = blocksOf(schedule.id);
            const isOpen = zoomIds.includes(schedule.id);
            const total = blocks.reduce((sum, b) => sum + calculateDuration(b.startTime, b.endTime), 0);
            const isSelected = selectedIds.includes(schedule.id) && !isZoomed;
            const isDropTarget = carry?.overId === schedule.id;
            const dimmed = isZoomed && !isOpen;
            const ringWidth = Math.max(2, 2.5 / view.zoom);
            const k = isOpen ? frameScale : 1;
            return (
              <article
                key={schedule.id}
                data-schedule-card={schedule.id}
                aria-label={`${schedule.name}, ${blocks.length} blocks`}
                tabIndex={0}
                onPointerDown={(event) => onCardPointerDown(event, schedule.id)}
                onPointerMove={onItemsPointerMove}
                onPointerUp={onItemsPointerUp}
                onPointerCancel={onItemsPointerUp}
                onClick={() => {
                  if (singleFocusId && schedule.id !== singleFocusId && !justCarriedRef.current) focusSchedule(schedule.id);
                }}
                onDoubleClick={(event) => {
                  if (!isZoomed && (event.target as HTMLElement).tagName !== 'INPUT') focusSchedule(schedule.id);
                }}
                onFocus={(event) => {
                  // Keyboard focus selects the card; a click is handled by pointerdown
                  if (!isZoomed && event.target === event.currentTarget && event.currentTarget.matches(':focus-visible')) select([schedule.id]);
                }}
                onKeyDown={(event) => onCardKeyDown(event, schedule.id)}
                className={`absolute flex flex-col overflow-hidden outline-none ${isOpen ? '' : '[&_[data-block-id]]:cursor-grab'}`}
                style={{
                  left: position.x,
                  top: position.y,
                  width: CARD_W,
                  height: CARD_H,
                  zIndex: isOpen ? 3 : isSelected ? 2 : 0,
                  borderRadius: 16 * k,
                  background: 'var(--surface)',
                  border: `${k}px solid var(--border)`,
                  boxShadow: isDropTarget
                    ? `0 0 0 ${ringWidth * 1.5}px #16a34a, 0 16px 40px rgba(22,163,74,0.25)`
                    : isSelected
                      ? `0 0 0 ${ringWidth}px #2563eb, 0 16px 40px rgba(37,99,235,0.2)`
                      : '0 1px 2px rgba(0,0,0,0.05), 0 8px 24px rgba(0,0,0,0.07)',
                  opacity: dimmed && !isDropTarget ? 0.25 : 1,
                  transition: cardTransition,
                  cursor: 'default',
                }}
              >
                <div
                  className="flex items-center flex-shrink-0"
                  style={{ height: 56 * k, gap: 8 * k, padding: `0 ${12 * k}px`, borderBottom: `${k}px solid var(--border)`, cursor: isZoomed ? 'default' : 'grab', touchAction: 'none' }}
                  onPointerDown={(event) => onHeaderPointerDown(event, schedule.id)}
                >
                  <svg width={14 * k} height={14 * k} viewBox="0 0 24 24" aria-hidden="true" className="flex-shrink-0" style={{ color: 'var(--text-muted)' }}>
                    {[6, 12, 18].map((cy) => [9, 15].map((cx) => <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r="1.7" fill="currentColor" />))}
                  </svg>
                  <input
                    type="text"
                    aria-label="Schedule name"
                    value={nameDrafts[schedule.id] ?? schedule.name}
                    maxLength={60}
                    ref={(el) => {
                      if (el && renameFocusId === schedule.id) {
                        setRenameFocusId(null);
                        el.focus();
                        el.select();
                      }
                    }}
                    onChange={(event) => setNameDrafts((drafts) => ({ ...drafts, [schedule.id]: event.target.value }))}
                    onBlur={() => commitRename(schedule)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') event.currentTarget.blur();
                      if (event.key === 'Escape') {
                        const input = event.currentTarget;
                        setNameDrafts((drafts) => {
                          const next = { ...drafts };
                          delete next[schedule.id];
                          return next;
                        });
                        requestAnimationFrame(() => input.blur());
                      }
                    }}
                    className="flex-1 min-w-0 m-0 border-solid border-transparent hover:border-gray-300 dark:hover:border-gray-600 focus:border-blue-500 bg-transparent font-semibold outline-none"
                    style={{
                      color: 'var(--text-primary)',
                      fontFamily: 'var(--font-display)',
                      marginBottom: 0,
                      height: 36 * k,
                      padding: `0 ${8 * k}px`,
                      borderWidth: k,
                      borderRadius: 8 * k,
                      fontSize: 18 * k,
                    }}
                  />
                </div>
                <div className="flex-1 min-h-0 flex items-center justify-center" style={{ padding: `${8 * k}px ${20 * k}px` }}>
                  <CardChart
                    timeBlocks={blocks}
                    editable={isOpen}
                    screenScale={isOpen ? detailScale : undefined}
                    fitBox={isOpen ? zoomedBodyBox : undefined}
                    handlers={isOpen ? handlersFor(schedule.id) : undefined}
                  />
                </div>
                {/* Zoomed in, the dial's center already shows the total */}
                {!isOpen && (
                  <div
                    className="flex items-center justify-between flex-shrink-0 px-4 text-[13px]"
                    style={{ height: 56, borderTop: '1px solid var(--border)', color: 'var(--text-muted)' }}
                  >
                    <span>{blocks.length} block{blocks.length !== 1 ? 's' : ''}{total > 0 && <> · {formatDuration(total)}</>}</span>
                    {isCurrent && <span className="text-xs font-semibold text-blue-600 dark:text-blue-400">In editor</span>}
                  </div>
                )}
              </article>
            );
          })}

          {notes.map((note) => (
            <div key={note.id} onPointerMove={onItemsPointerMove} onPointerUp={onItemsPointerUp} onPointerCancel={onItemsPointerUp}>
              <BoardNoteCard
                note={note}
                selected={selectedIds.includes(note.id) && !isZoomed}
                dimmed={isZoomed}
                zoom={view.zoom}
                autoFocus={noteFocusId === note.id}
                onPointerDown={onNotePointerDown}
                onResizeStart={onNoteResizeStart}
                onTextChange={onNoteTextChange}
                onAutoFocused={clearNoteFocus}
              />
            </div>
          ))}
        </div>
      </div>

      {/* Selection box */}
      {marquee && (
        <div
          className="fixed z-30 pointer-events-none rounded-sm"
          style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h, border: '1px solid #2563eb', background: 'rgba(37,99,235,0.08)' }}
        />
      )}

      {/* The block being carried to another card */}
      {carry && (
        <div
          className="fixed z-50 pointer-events-none flex items-center gap-2 rounded-full px-3 py-1.5 text-xs font-semibold shadow-lg"
          style={{ left: carry.x + 12, top: carry.y + 12, background: 'var(--surface)', border: '1px solid var(--border)', color: 'var(--text-primary)' }}
        >
          <span className="rounded-full" style={{ width: 8, height: 8, background: displayColor(carry.block.color, palette) }} />
          {carry.block.label}
          <span className="font-normal" style={{ color: 'var(--text-muted)' }}>
            {formatTo12Hour(carry.block.startTime)} – {formatTo12Hour(carry.block.endTime)}
          </span>
          {carry.overId && <span className="font-medium text-green-600 dark:text-green-400">Copy here</span>}
        </div>
      )}

      {/* Empty state */}
      {schedules.length === 0 && notes.length === 0 && (
        <div className="absolute z-30 top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 flex flex-col items-center gap-3 text-center">
          <span className="text-base font-semibold" style={{ color: 'var(--text-primary)' }}>No schedules yet</span>
          <span className="text-sm" style={{ color: 'var(--text-muted)' }}>Add one to start arranging your days.</span>
          <button
            type="button"
            onClick={handleNewSchedule}
            disabled={busy}
            className="mt-1 h-11 px-5 rounded-lg border-none text-sm font-semibold bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-50"
          >
            New schedule
          </button>
        </div>
      )}

      {/* Top left: back to the editor, or out of the zoomed-in view */}
      <div className={`fixed z-40 ${pillClass}`} style={{ ...pillStyle, top: 12, left: 12, maxWidth: 'calc(100vw - 64px)' }}>
        {isZoomed ? (
          <>
            <button type="button" onClick={zoomOut} className={pillButton} style={{ color: '#2563eb' }}>
              <Icon d={ICONS.back} />
              All schedules
            </button>
            <span className="text-xs" style={{ color: 'var(--text-muted)' }} aria-hidden="true">/</span>
            <span className="px-2 text-xs font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
              {singleFocusId ? findSchedule(singleFocusId)?.name : `Comparing ${zoomIds.length}`}
            </span>
          </>
        ) : (
          <>
            <button type="button" onClick={onClose} className={pillButton} style={{ color: '#2563eb' }} aria-label="Back to editor">
              <Icon d={ICONS.back} />
              <span className="hidden sm:inline">Editor</span>
            </button>
            {divider}
            <span className="px-2 text-xs font-semibold whitespace-nowrap" style={{ color: 'var(--text-primary)' }}>
              All schedules
              <span className="hidden sm:inline font-normal" style={{ color: 'var(--text-muted)' }}> · {schedules.length}</span>
            </span>
          </>
        )}
        {saveStatus && (
          <span
            role="status"
            className={`pr-2 text-xs whitespace-nowrap ${saveStatus === 'error' ? 'text-red-600 dark:text-red-400' : ''}`}
            style={saveStatus === 'error' ? undefined : { color: 'var(--text-muted)' }}
          >
            {saveStatus === 'saving' ? 'Saving…' : saveStatus === 'saved' ? 'Saved' : 'Not saved'}
          </span>
        )}
      </div>

      {/* Board tools (top center; beside the menu button on phones) */}
      {!isZoomed && (
        <div
          className={`fixed z-40 ${pillClass} left-1/2 -translate-x-1/2 max-sm:left-auto max-sm:right-[52px] max-sm:translate-x-0`}
          style={{ ...pillStyle, top: 12 }}
        >
          <button type="button" onClick={() => fitAll(true)} className={pillButton} style={{ color: 'var(--text-primary)' }} aria-label="Fit all">
            <Icon d={ICONS.fit} />
            <span className="hidden sm:inline">Fit all</span>
          </button>
          {divider}
          <button type="button" onClick={handleTidy} className={pillButton} style={{ color: 'var(--text-primary)' }} aria-label="Tidy">
            <Icon d={ICONS.tidy} />
            <span className="hidden sm:inline">Tidy</span>
          </button>
          {divider}
          <button type="button" onClick={handleNewNote} className={pillButton} style={{ color: 'var(--text-primary)' }} aria-label="New note">
            <Icon d={ICONS.note} />
            <span className="hidden sm:inline">Note</span>
          </button>
          {divider}
          <button
            type="button"
            onClick={handleNewSchedule}
            disabled={busy}
            className="border-none shadow-none rounded-full h-6 px-3 py-0 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-50"
            aria-label="New schedule"
          >
            <Icon d={ICONS.plus} width={2.5} />
            <span className="hidden sm:inline">New schedule</span>
          </button>
        </div>
      )}

      {/* Zoom controls (bottom left) */}
      <div className={`fixed z-40 ${pillClass}`} style={{ ...pillStyle, padding: '0 4px', bottom: 12, left: 12 }}>
        <button type="button" onClick={() => zoomAround(1 / 1.3)} aria-label="Zoom out" className="border-none shadow-none rounded-full w-6 h-6 p-0 flex items-center justify-center bg-transparent hover:bg-black/5 dark:hover:bg-white/10" style={{ color: 'var(--text-primary)' }}>
          <Icon d={ICONS.minus} width={2.5} />
        </button>
        <span className="text-xs font-medium text-center" style={{ minWidth: 44, color: 'var(--text-muted)' }}>{Math.round(view.zoom * 100)}%</span>
        <button type="button" onClick={() => zoomAround(1.3)} aria-label="Zoom in" className="border-none shadow-none rounded-full w-6 h-6 p-0 flex items-center justify-center bg-transparent hover:bg-black/5 dark:hover:bg-white/10" style={{ color: 'var(--text-primary)' }}>
          <Icon d={ICONS.plus} width={2.5} />
        </button>
      </div>

      {/* Previous / next while editing one card */}
      {singleFocusId && order.length > 1 && ([
        { direction: -1, label: 'Previous schedule', side: { left: 16 }, path: ICONS.prev, key: '←' },
        { direction: 1, label: 'Next schedule', side: { right: 16 }, path: ICONS.next, key: '→' },
      ] as const).map(({ direction, label, side, path, key }) => (
        <button
          key={label}
          type="button"
          onClick={() => stepFocus(direction)}
          aria-label={label}
          title={`${label} (${key})`}
          className="fixed z-40 flex items-center justify-center rounded-full p-0 shadow-md hover:opacity-90"
          style={{ ...side, top: '50%', transform: 'translateY(-50%)', width: 44, height: 44, background: 'var(--surface)', border: '1px solid var(--border)', color: 'var(--text-primary)' }}
        >
          <Icon d={path} size={18} />
        </button>
      ))}

      {hint && !toast && (
        <p className="hidden sm:block fixed z-30 bottom-5 left-32 right-32 m-0 text-center text-xs pointer-events-none" style={{ color: 'var(--text-muted)' }}>
          {hint}
        </p>
      )}

      {toast && (
        <div
          role="status"
          className={`fixed z-40 bottom-16 sm:bottom-5 left-1/2 -translate-x-1/2 px-4 py-2 rounded-full text-sm font-medium shadow-lg max-w-[calc(100vw-32px)] text-center ${toast.tone === 'error' ? 'bg-red-600 text-white' : 'bg-gray-900 text-white dark:bg-gray-100 dark:text-gray-900'}`}
        >
          {toast.text}
        </div>
      )}

      {/* Actions for the selection (bottom center) */}
      {!isZoomed && selectedIds.length > 0 && (
        <div
          className="fixed z-40 flex items-center gap-2 rounded-full max-sm:left-[136px] max-sm:right-3 sm:left-1/2 sm:-translate-x-1/2"
          style={{ bottom: 12, height: 40, padding: '0 6px 0 16px', background: 'var(--surface)', border: '1px solid var(--border)', boxShadow: '0 8px 24px rgba(0,0,0,0.12)' }}
        >
          {singleSchedule ? (
            <>
              <span className="hidden sm:block max-w-[160px] truncate text-[13px] font-semibold" style={{ color: 'var(--text-primary)' }}>{singleSchedule.name}</span>
              <span className="hidden sm:block flex-shrink-0" style={{ width: 1, height: 16, background: 'var(--border)' }} />
              <button
                type="button"
                onClick={() => focusSchedule(singleSchedule.id)}
                className="border-none shadow-none rounded-full h-7 px-3.5 py-0 text-[13px] font-semibold flex items-center gap-1.5 whitespace-nowrap bg-blue-600 hover:bg-blue-700 text-white"
              >
                <Icon d={ICONS.edit} size={13} />
                Edit
              </button>
              <button type="button" onClick={() => handleDuplicate(singleSchedule)} disabled={busy} aria-label="Duplicate schedule" className={barButton} style={{ color: 'var(--text-primary)' }}>
                <Icon d={ICONS.duplicate} size={13} />
                <span className="hidden sm:inline">Duplicate</span>
              </button>
              {confirmingDelete ? deleteConfirm('Delete?') : deleteButton}
            </>
          ) : singleNote ? (
            <>
              <span className="flex items-center gap-1" role="group" aria-label="Note color">
                {(Object.keys(NOTE_TINTS) as NoteColor[]).map((color) => (
                  <button
                    key={color}
                    type="button"
                    onClick={() => updateSelectedNotes({ color })}
                    aria-label={`${color} note`}
                    aria-pressed={singleNote.color === color}
                    className="w-5 h-5 p-0 rounded-full border-none"
                    style={{ background: NOTE_TINTS[color].swatch, boxShadow: singleNote.color === color ? '0 0 0 2px var(--surface), 0 0 0 4px var(--text-primary)' : 'none' }}
                  />
                ))}
              </span>
              <span className="flex-shrink-0" style={{ width: 1, height: 16, background: 'var(--border)' }} />
              <span className="flex items-center" role="group" aria-label="Text size">
                {(['s', 'm', 'l'] as NoteSize[]).map((size) => (
                  <button
                    key={size}
                    type="button"
                    onClick={() => updateSelectedNotes({ size })}
                    aria-pressed={singleNote.size === size}
                    className={`${barButton} w-7 justify-center px-0 uppercase`}
                    style={{ color: singleNote.size === size ? '#2563eb' : 'var(--text-muted)', fontWeight: singleNote.size === size ? 700 : 500 }}
                  >
                    {size}
                  </button>
                ))}
              </span>
              {confirmingDelete ? deleteConfirm('Delete?') : deleteButton}
            </>
          ) : (
            <>
              <span className="text-[13px] font-semibold whitespace-nowrap" style={{ color: 'var(--text-primary)' }}>{selectedIds.length} selected</span>
              <span className="flex-shrink-0" style={{ width: 1, height: 16, background: 'var(--border)' }} />
              {canCompare && (
                <button
                  type="button"
                  onClick={() => zoomTo(selectedSchedules.map((s) => s.id), true)}
                  className="border-none shadow-none rounded-full h-7 px-3.5 py-0 text-[13px] font-semibold flex items-center gap-1.5 whitespace-nowrap bg-blue-600 hover:bg-blue-700 text-white"
                >
                  <Icon d={ICONS.compare} size={13} />
                  Compare
                </button>
              )}
              {confirmingDelete ? deleteConfirm(`Delete ${selectedIds.length}?`) : deleteButton}
            </>
          )}
        </div>
      )}

      {editTarget && editSchedule && (
        <LabelModal
          isOpen
          startTime={editTarget.block?.startTime || editTarget.pending?.startTime || '00:00'}
          endTime={editTarget.block?.endTime || editTarget.pending?.endTime || '00:00'}
          onClose={() => setEditTarget(null)}
          onSave={handleSaveBlock}
          onDelete={editTarget.block ? handleDeleteBlock : undefined}
          availableColors={BLOCK_COLORS}
          mode={editTarget.block ? 'edit' : 'create'}
          initialLabel={editTarget.block?.label}
          initialColor={editTarget.block?.color}
        />
      )}
    </div>
  );
}
