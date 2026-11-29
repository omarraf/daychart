// Pure layout helpers and browser storage for the schedule board.
// Board coordinates are "world" px; the board's view transform maps them to the screen.

import type { Schedule } from '../types/schedule';

export const CARD_W = 360;
export const CARD_H = 432;
export const GAP = 60;
const ORIGIN_X = 80;
const ORIGIN_Y = 80;
export const MIN_ZOOM = 0.2;
export const MAX_ZOOM = 2.5;

export type Position = { x: number; y: number };
export type Layout = Record<string, Position>;
export type View = { zoom: number; panX: number; panY: number };
export type Rect = { x: number; y: number; w: number; h: number };

export type NoteColor = 'yellow' | 'blue' | 'green' | 'pink' | 'gray';
export type NoteSize = 's' | 'm' | 'l';

export interface BoardNote {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
  color: NoteColor;
  size: NoteSize;
}

export interface BoardState {
  cards: Layout;
  notes: BoardNote[];
}

// Tints over the surface color so notes read in light and dark mode
export const NOTE_TINTS: Record<NoteColor, { tint: string; border: string; swatch: string }> = {
  yellow: { tint: 'rgba(250,204,21,0.28)', border: 'rgba(202,138,4,0.45)', swatch: '#facc15' },
  blue: { tint: 'rgba(96,165,250,0.24)', border: 'rgba(37,99,235,0.4)', swatch: '#60a5fa' },
  green: { tint: 'rgba(52,211,153,0.24)', border: 'rgba(5,150,105,0.4)', swatch: '#34d399' },
  pink: { tint: 'rgba(244,114,182,0.24)', border: 'rgba(219,39,119,0.4)', swatch: '#f472b6' },
  gray: { tint: 'rgba(156,163,175,0.2)', border: 'rgba(107,114,128,0.4)', swatch: '#9ca3af' },
};

export const NOTE_FONT_SIZES: Record<NoteSize, number> = { s: 16, m: 26, l: 44 };

export const NOTE_DEFAULT_W = 240;
export const NOTE_DEFAULT_H = 160;
export const NOTE_MIN_W = 120;
export const NOTE_MIN_H = 64;

const storageKey = (userId: string) => `scheduleBoard:${userId}`;

export function loadBoard(userId: string): BoardState {
  try {
    const raw = localStorage.getItem(storageKey(userId));
    if (!raw) return { cards: {}, notes: [] };
    const parsed = JSON.parse(raw);
    // The first version stored only card positions, keyed by schedule id
    if (parsed && typeof parsed === 'object' && 'cards' in parsed) {
      return { cards: parsed.cards ?? {}, notes: Array.isArray(parsed.notes) ? parsed.notes : [] };
    }
    return { cards: parsed ?? {}, notes: [] };
  } catch {
    return { cards: {}, notes: [] };
  }
}

export function storeBoard(userId: string, state: BoardState) {
  try {
    localStorage.setItem(storageKey(userId), JSON.stringify(state));
  } catch {
    // Storage unavailable; the arrangement just resets next visit
  }
}

export function tidyLayout(schedules: Schedule[]): Layout {
  const count = schedules.length;
  const columns = Math.max(1, count <= 3 ? count : Math.ceil(count / 2));
  const layout: Layout = {};
  schedules.forEach((schedule, index) => {
    layout[schedule.id] = {
      x: ORIGIN_X + (index % columns) * (CARD_W + GAP),
      y: ORIGIN_Y + Math.floor(index / columns) * (CARD_H + GAP),
    };
  });
  return layout;
}

/** Keeps saved positions and places any schedule without one to the right of the board */
export function placeMissing(schedules: Schedule[], layout: Layout): Layout {
  const known = schedules.filter((schedule) => layout[schedule.id]);
  if (known.length === 0) return tidyLayout(schedules);
  const next: Layout = {};
  let rightEdge = -Infinity;
  let topY = Infinity;
  for (const schedule of known) {
    next[schedule.id] = layout[schedule.id];
    rightEdge = Math.max(rightEdge, layout[schedule.id].x + CARD_W);
    topY = Math.min(topY, layout[schedule.id].y);
  }
  for (const schedule of schedules) {
    if (next[schedule.id]) continue;
    next[schedule.id] = { x: rightEdge + GAP, y: topY };
    rightEdge += GAP + CARD_W;
  }
  return next;
}

/** The view that fits `box` (world) inside `area` (screen) */
export function fitRect(box: Rect, area: Rect, maxZoom: number): View {
  const zoom = Math.max(MIN_ZOOM, Math.min(maxZoom, area.w / box.w, area.h / box.h));
  return {
    zoom,
    panX: area.x + (area.w - box.w * zoom) / 2 - box.x * zoom,
    panY: area.y + (area.h - box.h * zoom) / 2 - box.y * zoom,
  };
}

export function boundsOf(rects: Rect[]): Rect | null {
  if (rects.length === 0) return null;
  const minX = Math.min(...rects.map((r) => r.x));
  const minY = Math.min(...rects.map((r) => r.y));
  const maxX = Math.max(...rects.map((r) => r.x + r.w));
  const maxY = Math.max(...rects.map((r) => r.y + r.h));
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

export function rectsIntersect(a: Rect, b: Rect) {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/** Card ids in reading order: rows top to bottom (cards within half a card's height share a row), then left to right */
export function readingOrder(ids: string[], layout: Layout): string[] {
  const placed = ids.filter((id) => layout[id]).sort((a, b) => layout[a].y - layout[b].y);
  const rows: string[][] = [];
  for (const id of placed) {
    const row = rows[rows.length - 1];
    if (row && layout[id].y - layout[row[0]].y < CARD_H / 2) row.push(id);
    else rows.push([id]);
  }
  return rows.flatMap((row) => row.sort((a, b) => layout[a].x - layout[b].x));
}

/** Temporary side-by-side slots for comparing cards, starting where the first of them sits */
export function compareSlots(ids: string[], layout: Layout): Layout {
  const ordered = readingOrder(ids, layout);
  const x0 = Math.min(...ordered.map((id) => layout[id].x));
  const y0 = Math.min(...ordered.map((id) => layout[id].y));
  const slots: Layout = {};
  ordered.forEach((id, index) => {
    slots[id] = { x: x0 + index * (CARD_W + GAP), y: y0 };
  });
  return slots;
}
