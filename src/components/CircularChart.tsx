import { useState, useRef, useCallback, useEffect, useLayoutEffect, useId, useReducer } from 'react';
import type { TimeBlock } from '../types/schedule';
import {
  timeStringToMinutes,
  minutesToTimeString,
  calculateDuration,
  snapToFiveMinutes,
  formatHourTo12Hour,
  formatTo12Hour,
  formatDuration,
  validateTimeBlock,
  adjustTimeBlock,
} from '../utils/timeUtils';
import { useAppearance, displayColor, SKETCH_FONT } from '../theme/appearance';
import { sketchPath, sketchCircle, seedFrom } from '../theme/sketch';

type LabelOrientation = 'curved' | 'radial';

interface BlockLabelLayout {
  orientation: LabelOrientation;
  fontSize: number;
  lines: string[];
}

let measureContext: CanvasRenderingContext2D | null | undefined;

// Measure rendered text width so labels are fitted to real glyph widths, not a per-char guess
function measureTextWidth(text: string, fontSize: number, fontWeight: number, fontFamily: string): number {
  if (measureContext === undefined) {
    measureContext = typeof document !== 'undefined'
      ? document.createElement('canvas').getContext('2d')
      : null;
  }
  if (!measureContext) return text.length * fontSize * 0.6;
  measureContext.font = `${fontWeight} ${fontSize}px ${fontFamily}`;
  return measureContext.measureText(text).width;
}

// Longest prefix (with ellipsis) that fits, plus how many original characters it kept
function truncateToWidth(text: string, maxWidth: number, measure: (s: string) => number): { text: string; kept: number } | null {
  if (measure(text) <= maxWidth) return { text, kept: text.length };
  for (let kept = text.length - 1; kept >= 1; kept--) {
    const candidate = `${text.slice(0, kept).trimEnd()}…`;
    if (measure(candidate) <= maxWidth) return { text: candidate, kept };
  }
  return null;
}

/**
 * Fit a name into the chart's empty center: shrink a little, then wrap to two lines,
 * then end the second line with an ellipsis. Keeps long names inside the inner ring.
 */
function fitCenterText(
  text: string,
  baseSize: number,
  maxWidth: number,
  fontWeight: number,
  fontFamily: string,
): { fontSize: number; lines: string[] } {
  const sizes = [baseSize, Math.round(baseSize * 0.9), Math.round(baseSize * 0.8)];
  for (const fontSize of sizes) {
    if (measureTextWidth(text, fontSize, fontWeight, fontFamily) <= maxWidth) return { fontSize, lines: [text] };
  }
  const fontSize = sizes[sizes.length - 1];
  const measure = (s: string) => measureTextWidth(s, fontSize, fontWeight, fontFamily);
  const words = text.split(/\s+/);
  let first = '';
  let index = 0;
  while (index < words.length) {
    const candidate = first ? `${first} ${words[index]}` : words[index];
    if (measure(candidate) > maxWidth) break;
    first = candidate;
    index++;
  }
  if (!first) {
    // One very long word: no wrap point, so just shorten it
    return { fontSize, lines: [truncateToWidth(text, maxWidth, measure)?.text ?? '…'] };
  }
  const rest = words.slice(index).join(' ');
  return { fontSize, lines: [first, truncateToWidth(rest, maxWidth, measure)?.text ?? '…'] };
}

// Split at the word break that best balances two lines, if both lines fit
function wrapToTwoLines(text: string, maxWidth: number, measure: (s: string) => number): string[] | null {
  const words = text.split(' ');
  let best: string[] | null = null;
  let bestWidest = Infinity;
  for (let i = 1; i < words.length; i++) {
    const lines = [words.slice(0, i).join(' '), words.slice(i).join(' ')];
    const widest = Math.max(...lines.map(measure));
    if (widest <= maxWidth && widest < bestWidest) {
      best = lines;
      bestWidest = widest;
    }
  }
  return best;
}

// Arc used as a textPath. Bottom-half labels run counter-clockwise so they read upright.
function describeLabelArc(cx: number, cy: number, r: number, startAngle: number, endAngle: number, reverse: boolean): string {
  const span = Math.min(endAngle - startAngle, 359.9);
  const toPoint = (angle: number) => {
    const rad = ((angle - 90) * Math.PI) / 180;
    return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
  };
  const from = toPoint(reverse ? startAngle + span : startAngle);
  const to = toPoint(reverse ? startAngle : startAngle + span);
  const largeArc = span > 180 ? 1 : 0;
  return `M ${from.x} ${from.y} A ${r} ${r} 0 ${largeArc} ${reverse ? 0 : 1} ${to.x} ${to.y}`;
}

const MIN_VISIBLE_LABEL_CHARS = 4;

// Fractional minutes since midnight, so the hand moves smoothly second by second
const getCurrentMinutes = () => {
  const now = new Date();
  return now.getHours() * 60 + now.getMinutes() + now.getSeconds() / 60;
};

// "1:19:42", "19:42"
function formatCountdown(totalSeconds: number): string {
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const sec = totalSeconds % 60;
  const pad = (n: number) => n.toString().padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}

// "1h 20m", "25m", "2h"
function formatShortDuration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m}m`;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

// "12 PM", "9:30 AM"
function formatClockTime(totalMinutes: number): string {
  const minutes = ((totalMinutes % 1440) + 1440) % 1440;
  const h24 = Math.floor(minutes / 60);
  const m = minutes % 60;
  const h12 = h24 % 12 || 12;
  const period = h24 >= 12 ? 'PM' : 'AM';
  return m ? `${h12}:${m.toString().padStart(2, '0')} ${period}` : `${h12} ${period}`;
}

// Relative luminance (WCAG) of a hex color; null if it can't be parsed
function getLuminance(hex: string): number | null {
  const match = hex.trim().match(/^#?([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!match) return null;
  const digits = match[1].length === 3 ? match[1].replace(/./g, (c) => c + c) : match[1];
  const [r, g, b] = [0, 2, 4].map((i) => {
    const channel = parseInt(digits.slice(i, i + 2), 16) / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

// Light blocks (pastels, yellow, sky) get dark text; mid and dark tones keep white
function getBlockTextColor(blockColor: string): string {
  const luminance = getLuminance(blockColor);
  return luminance !== null && luminance > 0.4 ? '#1f2937' : '#ffffff';
}

interface CircularChartProps {
  timeBlocks: TimeBlock[];
  onBlockCreated: (startTime: string, endTime: string) => void;
  onBlockClick: (block: TimeBlock) => void;
  onBlockChanged: (block: TimeBlock) => void;
  activeBlock?: TimeBlock | null;
  sidebarOpen?: boolean;
  sidebarWidth?: number;
  readOnly?: boolean;
  previewSize?: number;
  /** Use the full desktop layout (all hour labels, larger text) even at a preview size */
  detailed?: boolean;
  /** Show the "Drag blocks to move" hint under the chart */
  showHint?: boolean;
  previewCursorTime?: string;
  // Live mode: current-time hand and a "now / next" readout in the center
  showNow?: boolean;
}

export default function CircularChart({
  timeBlocks,
  onBlockCreated,
  onBlockClick,
  onBlockChanged,
  activeBlock,
  sidebarOpen = false,
  sidebarWidth = 280,
  readOnly = false,
  previewSize,
  detailed = false,
  showHint = true,
  previewCursorTime,
  showNow = false,
}: CircularChartProps) {
  const svgRef = useRef<SVGSVGElement>(null);
  const { palette, sketch } = useAppearance();
  // Labels are fitted by measuring text, so measure again once a web font finishes loading
  const [, remeasure] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const fonts = typeof document !== 'undefined' ? document.fonts : undefined;
    fonts?.addEventListener('loadingdone', remeasure);
    return () => fonts?.removeEventListener('loadingdone', remeasure);
  }, []);
  const [nowMinutes, setNowMinutes] = useState(getCurrentMinutes);
  useEffect(() => {
    if (!showNow) return;
    setNowMinutes(getCurrentMinutes());
    const interval = window.setInterval(() => setNowMinutes(getCurrentMinutes()), 1000);
    return () => window.clearInterval(interval);
  }, [showNow]);
  // Mouse users see resize dots on the hovered block. Touch can't hover, so a tap selects a
  // block instead: its dots show, and a second tap opens it for editing.
  const [canHover] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia?.('(hover: hover) and (pointer: fine)').matches
  );
  const [selectedBlockId, setSelectedBlockId] = useState<string | null>(null);
  // Where the resting center readout (total, live countdown) sits, so callouts can stop short of it
  const centerDisplayRef = useRef<SVGGElement>(null);
  const [centerBox, setCenterBox] = useState<{ x: number; y: number; width: number; height: number } | null>(null);
  const selectedBlock = canHover ? null : timeBlocks.find((block) => block.id === selectedBlockId) ?? null;
  // A tap anywhere that isn't on a block (the empty ring, the center, outside the chart) deselects
  useEffect(() => {
    if (!selectedBlockId) return;
    const clearOnOutsideTap = (event: PointerEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest('[data-block-id]')) setSelectedBlockId(null);
    };
    document.addEventListener('pointerdown', clearOnOutsideTap, true);
    return () => document.removeEventListener('pointerdown', clearOnOutsideTap, true);
  }, [selectedBlockId]);
  // Touch: the first tap selects a block, a tap on the selected block opens it
  const tapBlock = (block: TimeBlock) => {
    if (!canHover && selectedBlockId !== block.id) {
      setSelectedBlockId(block.id);
      return;
    }
    onBlockClick(block);
  };
  const labelIdPrefix = `block-label-${useId().replace(/:/g, '')}`;
  // Labels are fitted using measured text widths, so re-fit once web fonts finish loading
  const [, setFontsLoaded] = useState(false);
  useEffect(() => {
    let cancelled = false;
    document.fonts?.ready.then(() => {
      if (!cancelled) setFontsLoaded(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  const [isDragging, setIsDragging] = useState(false);
  const [dragStart, setDragStart] = useState<number | null>(null);
  const [dragProgress, setDragProgress] = useState(0);
  const [hasMovedEnough, setHasMovedEnough] = useState(false);
  const [hoveredBlock, setHoveredBlock] = useState<TimeBlock | null>(null);
  const [viewport, setViewport] = useState(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 0,
    height: typeof window !== 'undefined' ? window.innerHeight : 0,
  }));
  const lastDragMinutesRef = useRef<number | null>(null);
  const blockDragRef = useRef<{
    block: TimeBlock;
    mode: 'move' | 'start' | 'end';
    pointerId: number;
    lastMinutes: number;
    delta: number;
    clientX: number;
    clientY: number;
    moved: boolean;
    preview: TimeBlock;
  } | null>(null);
  const [blockPreview, setBlockPreview] = useState<TimeBlock | null>(null);
  // Something other than the resting readout fills the center (a block's details, a drag)
  const isCenterBusy = !!(blockPreview || activeBlock || hoveredBlock || selectedBlock || (isDragging && hasMovedEnough));
  const previewValidation = blockPreview
    ? validateTimeBlock(blockPreview, timeBlocks, blockPreview.id)
    : null;

  const DRAG_THRESHOLD_MINUTES = 5;

  useEffect(() => {
    const handleResize = () => {
      setViewport({
        width: window.innerWidth,
        height: window.innerHeight,
      });
    };

    handleResize();
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const defaultSize = 720;
  const isMobile = !detailed && (previewSize !== undefined || viewport.width < 1024);

  const baseLabelMargin = isMobile ? 24 : 35;
  const estimatedLabelMargin = baseLabelMargin;

  const mobileHeightOffset = 120; // floating pill + schedule title, no bottom nav
  const desktopHeightOffset = 120; // floating pill + schedule title

  const sidePadding = isMobile ? 8 : 24;
  const availableWidth = viewport.width - (sidebarOpen && viewport.width >= 640 ? sidebarWidth : 0);
  const widthBound = viewport.width
    ? (availableWidth - sidePadding) / 1.17
    : defaultSize;

  const minSize = isMobile ? 280 : 380;
  const maxSize = isMobile ? 900 : 1400;
  const hourLabelFontSize = (isMobile ? 10 : 11) + (sketch ? 2 : 0);
  // Empty canvas left below the 12 PM label for a chart of size `size`
  const spaceBelowHourLabel = (size: number) =>
    Math.max(baseLabelMargin, size * 0.085) + size * 0.5 - size * 0.42 - Math.max(6, size * 0.02) - hourLabelFontSize;
  const fitSize = (reserved: number) => {
    const heightBound = viewport.height
      ? viewport.height - (isMobile ? mobileHeightOffset : desktopHeightOffset) - reserved - estimatedLabelMargin * 2
      : defaultSize;
    return Math.min(Math.max(Math.min(heightBound, widthBound), minSize), maxSize);
  };

  // The usage hint sits under the chart, tucked up into the empty space below 12 PM. Its
  // height is still reserved so it stays clear of anything pinned to the bottom (banner).
  const hintVisible = showHint && !readOnly && timeBlocks.length > 0;
  const hintHeight = hintVisible ? (isMobile ? 32 : 40) : 0;
  const hintGap = 6;
  const boundedSize = fitSize(hintHeight);
  const chartSize = previewSize ?? (Number.isFinite(boundedSize) ? boundedSize : defaultSize);
  const hintSpace = hintVisible ? spaceBelowHourLabel(chartSize) - hintGap - hintHeight : 0;
  const hintBottom = Math.max(0, hintSpace); // from the svg's bottom edge
  const hintPadding = Math.max(0, -hintSpace); // what doesn't fit pads the chart's box

  const labelMargin = Math.max(baseLabelMargin, chartSize * 0.085);
  const canvasSize = chartSize + labelMargin * 2;
  const center = canvasSize / 2;
  const radius = chartSize * 0.39;
  const innerRadius = radius * 0.62;
  const hourLabelGap = Math.max(6, chartSize * 0.02);
  const tickInnerOffset = chartSize * 0.01;
  const tickOuterOffset = chartSize * 0.03;

  // Block labels scale with the chart instead of staying fixed at 10–12px
  const ringWidth = radius - innerRadius;
  const labelRadius = (radius + innerRadius) / 2;
  const labelPadding = Math.max(6, ringWidth * 0.08);
  // Kalam (Sketch style) runs small for its size, so it gets a little more room
  const labelFontSize = Math.min(16, Math.max(11, chartSize * 0.02)) * (sketch ? 1.15 : 1);
  const minLabelFontSize = Math.max(10, labelFontSize * 0.85);
  const labelWeight = sketch ? 700 : 600;
  // In Sketch style a soft paper-colored halo lifts labels off the hatching
  const labelHalo = sketch
    ? { stroke: 'var(--page-bg)', strokeWidth: 4, strokeOpacity: 0.9, strokeLinejoin: 'round' as const, paintOrder: 'stroke' }
    : {};
  const labelFontFamily = sketch
    ? SKETCH_FONT
    : typeof document !== 'undefined'
      ? getComputedStyle(document.body).fontFamily
      : 'sans-serif';

  /**
   * Pick the label orientation that fits the block best:
   * - curved along the arc for long blocks
   * - radial (pointing outward) for short blocks, where the ring's thickness gives more room
   * Full labels win over truncated ones; ties go to whichever reads closer to horizontal.
   * Labels that can't show at least a few characters are hidden (hover/list still show them).
   */
  const getBlockLabelLayout = (block: TimeBlock, startAngle: number, endAngle: number): BlockLabelLayout | null => {
    const spanRad = ((endAngle - startAngle) * Math.PI) / 180;
    const midRad = (((startAngle + endAngle) / 2) * Math.PI) / 180;

    const options: { orientation: LabelOrientation; length: number; thickness: number; horizontality: number }[] = [
      {
        orientation: 'curved',
        length: spanRad * labelRadius - labelPadding * 2,
        thickness: ringWidth - labelPadding * 2,
        horizontality: Math.abs(Math.cos(midRad)),
      },
      {
        orientation: 'radial',
        length: ringWidth - labelPadding * 2,
        // Narrowest point of a radial label is at the inner edge of the ring
        thickness: spanRad * (innerRadius + labelPadding) - 4,
        horizontality: Math.abs(Math.sin(midRad)),
      },
    ];

    let best: BlockLabelLayout | null = null;
    let bestScore = -Infinity;

    for (const option of options) {
      for (const fontSize of [labelFontSize, minLabelFontSize]) {
        if (option.thickness < fontSize * 1.15) continue;

        const measure = (s: string) => measureTextWidth(s, fontSize, 600, labelFontFamily);
        let lines: string[] | null = null;
        let kept = 0;

        const fitted = truncateToWidth(block.label, option.length, measure);
        if (fitted && fitted.kept === block.label.length) {
          lines = [fitted.text];
          kept = fitted.kept;
        } else {
          // Wrap long names onto two lines when the ring is thick enough.
          // Curved lines sit off the center radius, so budget for the shorter inner line.
          const wrapLength = option.orientation === 'curved'
            ? option.length * ((labelRadius - fontSize) / labelRadius)
            : option.length;
          const wrapped = option.thickness >= fontSize * 2.4
            ? wrapToTwoLines(block.label, wrapLength, measure)
            : null;
          if (wrapped) {
            lines = wrapped;
            kept = block.label.length;
          } else if (fitted) {
            lines = [fitted.text];
            kept = fitted.kept;
          }
        }

        if (!lines || kept < Math.min(block.label.length, MIN_VISIBLE_LABEL_CHARS)) continue;

        const isFull = kept === block.label.length;
        // Full label > bigger font > one line > more characters > closer to horizontal
        const score = (isFull ? 1e6 : 0) + fontSize * 1e4 + (lines.length === 1 ? 1e3 : 0) + kept * 10 + option.horizontality;

        if (score > bestScore) {
          best = { orientation: option.orientation, fontSize, lines };
          bestScore = score;
        }
        if (isFull) break; // no need to try a smaller font once the full label fits
      }
    }

    return best;
  };

  const angleToMinutes = (angle: number): number => {
    const normalizedAngle = ((angle % 360) + 360) % 360;
    const minutes = (normalizedAngle / 360) * (24 * 60);
    return snapToFiveMinutes(minutes);
  };

  const minutesToAngle = (minutes: number): number => {
    return (minutes / (24 * 60)) * 360;
  };

  const isPointInDraggableArea = (e: React.MouseEvent | React.TouchEvent): boolean => {
    if (!svgRef.current) return false;
    const rect = svgRef.current.getBoundingClientRect();
    let clientX: number, clientY: number;

    if ('touches' in e) {
      const touch = e.touches[0];
      if (!touch) return false;
      clientX = touch.clientX;
      clientY = touch.clientY;
    } else {
      clientX = e.clientX;
      clientY = e.clientY;
    }

    const x = (clientX - rect.left) * canvasSize / rect.width - center;
    const y = (clientY - rect.top) * canvasSize / rect.height - center;
    const distance = Math.sqrt(x * x + y * y);

    return distance >= innerRadius * 0.9 && distance <= radius + 10;
  };

  const getAngleFromEvent = (e: React.MouseEvent | MouseEvent | React.TouchEvent | TouchEvent): number => {
    if (!svgRef.current) return 0;
    const rect = svgRef.current.getBoundingClientRect();
    let clientX: number, clientY: number;

    if ('touches' in e) {
      const touch = e.touches[0] || e.changedTouches?.[0];
      if (!touch) return 0;
      clientX = touch.clientX;
      clientY = touch.clientY;
    } else {
      clientX = e.clientX;
      clientY = e.clientY;
    }

    const x = (clientX - rect.left) * canvasSize / rect.width - center;
    const y = (clientY - rect.top) * canvasSize / rect.height - center;
    const angle = (Math.atan2(y, x) * 180) / Math.PI + 90;
    return angle;
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    if (readOnly) return;
    if (e.button !== 0 || blockDragRef.current) return;
    if (!isPointInDraggableArea(e)) return;

    const angle = getAngleFromEvent(e);
    const minutes = angleToMinutes(angle);
    setDragStart(minutes);
    setDragProgress(0);
    setHasMovedEnough(false);
    lastDragMinutesRef.current = minutes;
    setIsDragging(true);
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    if (readOnly) return;
    if (!isPointInDraggableArea(e)) return;
    e.preventDefault();

    const angle = getAngleFromEvent(e);
    const minutes = angleToMinutes(angle);
    setDragStart(minutes);
    setDragProgress(0);
    setHasMovedEnough(false);
    lastDragMinutesRef.current = minutes;
    setIsDragging(true);
  };

  const handleMouseMove = useCallback(
    (e: MouseEvent | TouchEvent) => {
      if (!svgRef.current || !isDragging || dragStart === null) return;

      const rect = svgRef.current.getBoundingClientRect();
      let clientX: number, clientY: number;

      if ('touches' in e) {
        const touch = e.touches[0];
        if (!touch) return;
        clientX = touch.clientX;
        clientY = touch.clientY;
      } else {
        clientX = e.clientX;
        clientY = e.clientY;
      }

      const x = (clientX - rect.left) * canvasSize / rect.width - center;
      const y = (clientY - rect.top) * canvasSize / rect.height - center;
      const angle = (Math.atan2(y, x) * 180) / Math.PI + 90;
      const minutes = angleToMinutes(angle);

      const lastMinutes = lastDragMinutesRef.current ?? minutes;
      let diff = minutes - lastMinutes;
      if (diff > 720) diff -= 1440;
      if (diff < -720) diff += 1440;

      setDragProgress((prev) => {
        const next = Math.max(0, Math.min(24 * 60, prev + diff));

        if (!hasMovedEnough && next >= DRAG_THRESHOLD_MINUTES) {
          setHasMovedEnough(true);
          if ('touches' in e) {
            e.preventDefault();
          }
        }

        if (hasMovedEnough && 'touches' in e) {
          e.preventDefault();
        }

        return next;
      });

      lastDragMinutesRef.current = minutes;
    },
    [isDragging, dragStart, center, canvasSize, hasMovedEnough, DRAG_THRESHOLD_MINUTES]
  );

  const handleMouseUp = useCallback(() => {
    if (isDragging && hasMovedEnough && dragStart !== null && dragProgress >= 5) {
      const startTime = minutesToTimeString(dragStart);
      const endTime = minutesToTimeString((dragStart + dragProgress) % (24 * 60));
      onBlockCreated(startTime, endTime);

      if ('vibrate' in navigator) {
        navigator.vibrate(50);
      }
    }

    lastDragMinutesRef.current = null;
    setIsDragging(false);
    setDragStart(null);
    setDragProgress(0);
    setHasMovedEnough(false);
  }, [isDragging, hasMovedEnough, dragStart, dragProgress, onBlockCreated]);

  useEffect(() => {
    if (isDragging) {
      document.addEventListener('mousemove', handleMouseMove);
      document.addEventListener('mouseup', handleMouseUp);
      document.addEventListener('touchmove', handleMouseMove, { passive: false });
      document.addEventListener('touchend', handleMouseUp);

      return () => {
        document.removeEventListener('mousemove', handleMouseMove);
        document.removeEventListener('mouseup', handleMouseUp);
        document.removeEventListener('touchmove', handleMouseMove);
        document.removeEventListener('touchend', handleMouseUp);
      };
    }
  }, [isDragging, handleMouseMove, handleMouseUp]);

  const startBlockDrag = (event: React.PointerEvent<SVGElement>, block: TimeBlock, mode: 'move' | 'start' | 'end') => {
    if (readOnly) return;
    if (!event.isPrimary || event.button !== 0 || blockDragRef.current) return;
    event.stopPropagation();
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    blockDragRef.current = {
      block, mode, pointerId: event.pointerId,
      lastMinutes: angleToMinutes(getAngleFromEvent(event)),
      delta: 0, clientX: event.clientX, clientY: event.clientY,
      moved: false, preview: block,
    };
    setBlockPreview(block);
  };

  const moveBlockDrag = (event: React.PointerEvent<SVGSVGElement>) => {
    const drag = blockDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const minutes = angleToMinutes(getAngleFromEvent(event));
    let difference = minutes - drag.lastMinutes;
    if (difference > 720) difference -= 1440;
    if (difference < -720) difference += 1440;
    drag.lastMinutes = minutes;
    drag.delta += difference;
    if (Math.hypot(event.clientX - drag.clientX, event.clientY - drag.clientY) >= 4) drag.moved = true;
    if (!drag.moved) return;

    drag.preview = adjustTimeBlock(drag.block, drag.mode, drag.delta);
    setBlockPreview(drag.preview);
  };

  const finishBlockDrag = (event: React.PointerEvent<SVGSVGElement>, cancelled = false) => {
    const drag = blockDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    blockDragRef.current = null;
    setBlockPreview(null);
    setHoveredBlock(null);
    if (cancelled) return;
    if (!drag.moved) {
      tapBlock(drag.block);
    } else {
      // Keep a just-moved block selected on touch so its dots stay up for fine-tuning
      if (!canHover) setSelectedBlockId(drag.block.id);
      if (validateTimeBlock(drag.preview, timeBlocks, drag.block.id).valid) onBlockChanged(drag.preview);
    }
  };

  const renderHourLabels = () => {
    const labels = [];
    const hoursToShow = isMobile ? [0, 6, 12, 18] : [0, 3, 6, 9, 12, 15, 18, 21];

    for (const hour of hoursToShow) {
      const angle = (hour / 24) * 360;
      const angleRad = ((angle - 90) * Math.PI) / 180;
      // Anchor each label by the edge facing the ring, so the gap past the tick is the
      // same at every hour (centering made the wide side labels hug the ring while
      // 12 AM / 12 PM floated off it).
      const cos = Math.cos(angleRad);
      const sin = Math.sin(angleRad);
      const labelRadius = radius + tickOuterOffset + hourLabelGap;
      const x = center + labelRadius * cos;
      const y = center + labelRadius * sin;
      const textAnchor = cos > 0.3 ? 'start' : cos < -0.3 ? 'end' : 'middle';
      const dominantBaseline = sin > 0.3 ? 'hanging' : sin < -0.3 ? 'alphabetic' : 'middle';

      labels.push(
        <text
          key={`hour-${hour}`}
          x={x}
          y={y}
          textAnchor={textAnchor}
          dominantBaseline={dominantBaseline}
          fill="var(--text-muted)"
          fontSize={hourLabelFontSize}
          fontWeight={sketch ? 700 : 500}
        >
          {formatHourTo12Hour(hour)}
        </text>
      );
    }

    return labels;
  };

  const renderHourTicks = () => {
    const ticks = [];
    for (let i = 0; i < 24; i++) {
      const angle = (i / 24) * 360;
      const angleRad = ((angle - 90) * Math.PI) / 180;
      // Every third hour (the labelled ones) gets a slightly longer, stronger tick
      const isMajor = i % 3 === 0;
      const outerOffset = isMajor ? tickOuterOffset : tickInnerOffset + (tickOuterOffset - tickInnerOffset) * 0.6;
      const x1 = center + (radius + tickInnerOffset) * Math.cos(angleRad);
      const y1 = center + (radius + tickInnerOffset) * Math.sin(angleRad);
      const x2 = center + (radius + outerOffset) * Math.cos(angleRad);
      const y2 = center + (radius + outerOffset) * Math.sin(angleRad);

      ticks.push(
        <line
          key={`tick-${i}`}
          x1={x1}
          y1={y1}
          x2={x2}
          y2={y2}
          stroke="var(--chart-tick)"
          strokeWidth={isMajor ? 1.5 : 1}
          strokeLinecap="round"
          opacity={isMajor ? 0.9 : 0.55}
        />
      );
    }
    return ticks;
  };

  const renderHourSegments = () => {
    const segments = [];
    for (let hour = 0; hour < 24; hour++) {
      const startAngle = (hour / 24) * 360;
      const endAngle = ((hour + 1) / 24) * 360;
      const startAngleRad = ((startAngle - 90) * Math.PI) / 180;
      const endAngleRad = ((endAngle - 90) * Math.PI) / 180;

      const x1 = center + innerRadius * Math.cos(startAngleRad);
      const y1 = center + innerRadius * Math.sin(startAngleRad);
      const x2 = center + radius * Math.cos(startAngleRad);
      const y2 = center + radius * Math.sin(startAngleRad);
      const x3 = center + radius * Math.cos(endAngleRad);
      const y3 = center + radius * Math.sin(endAngleRad);
      const x4 = center + innerRadius * Math.cos(endAngleRad);
      const y4 = center + innerRadius * Math.sin(endAngleRad);

      const path = `
        M ${x1} ${y1}
        L ${x2} ${y2}
        A ${radius} ${radius} 0 0 1 ${x3} ${y3}
        L ${x4} ${y4}
        A ${innerRadius} ${innerRadius} 0 0 0 ${x1} ${y1}
        Z
      `;

      segments.push(
        <path
          key={`segment-${hour}`}
          d={path}
          fill="var(--chart-segment)"
          stroke="none"
        />
      );
    }
    return segments;
  };

  const renderHourDividers = () => {
    const dividers = [];
    for (let i = 0; i < 24; i++) {
      const angle = (i / 24) * 360;
      const angleRad = ((angle - 90) * Math.PI) / 180;
      const x1 = center + innerRadius * Math.cos(angleRad);
      const y1 = center + innerRadius * Math.sin(angleRad);
      const x2 = center + radius * Math.cos(angleRad);
      const y2 = center + radius * Math.sin(angleRad);

      dividers.push(
        <line
          key={`divider-${i}`}
          x1={x1}
          y1={y1}
          x2={x2}
          y2={y2}
          stroke="var(--chart-divider)"
          strokeWidth="1.5"
        />
      );
    }
    return dividers;
  };

  const renderBlockLabel = (
    blockId: string,
    layout: BlockLabelLayout,
    startAngle: number,
    endAngle: number,
    textColor: string,
  ) => {
    const { orientation, fontSize, lines } = layout;

    // Center the stack of name lines on the label radius
    const lineHeight = fontSize * 1.15;
    const placedLines = lines.map((text, i) => ({
      text,
      dy: (i - (lines.length - 1) / 2) * lineHeight + fontSize * 0.35,
    }));

    const midAngle = (startAngle + endAngle) / 2;

    if (orientation === 'curved') {
      const pathId = `${labelIdPrefix}-${blockId}`;
      const isBottomHalf = midAngle > 90 && midAngle < 270;
      return (
        <g pointerEvents="none">
          <path id={pathId} d={describeLabelArc(center, center, labelRadius, startAngle, endAngle, isBottomHalf)} fill="none" />
          {placedLines.map((line, i) => (
            <text key={i} dy={line.dy} fill={textColor} fontWeight={labelWeight} style={{ fontSize: `${fontSize}px` }} {...labelHalo}>
              <textPath href={`#${pathId}`} startOffset="50%" textAnchor="middle">{line.text}</textPath>
            </text>
          ))}
        </g>
      );
    }

    // Radial: right half reads outward from the center, left half reads inward
    const midAngleRad = ((midAngle - 90) * Math.PI) / 180;
    const x = center + labelRadius * Math.cos(midAngleRad);
    const y = center + labelRadius * Math.sin(midAngleRad);
    const rotation = midAngle < 180 ? midAngle - 90 : midAngle + 90;

    return (
      <g pointerEvents="none" transform={`rotate(${rotation}, ${x}, ${y})`}>
        {placedLines.map((line, i) => (
          <text key={i} x={x} y={y} dy={line.dy} textAnchor="middle" fill={textColor} fontWeight={labelWeight} style={{ fontSize: `${fontSize}px` }} {...labelHalo}>
            {line.text}
          </text>
        ))}
      </g>
    );
  };

  /**
   * Blocks too thin for an in-ring label get a callout just inside the ring, in the empty
   * center: a dot in the block's color at its inner edge, with the name running inward.
   * Neighbouring callouts are nudged apart; ones that would drift too far are dropped
   * (hover and the list still show them).
   */
  const renderInnerCallouts = () => {
    const calloutFontSize = Math.max(10, labelFontSize * 0.8);
    const dotRadius = innerRadius - Math.max(6, ringWidth * 0.06);
    const textRadius = dotRadius - calloutFontSize * 0.8;
    // Keep clear of the center readout
    const maxLength = innerRadius * 0.38;
    const minSeparation = (calloutFontSize * 1.3) / (textRadius - maxLength / 2);
    const maxShift = minSeparation * 2.5;

    const candidates = timeBlocks
      .map((originalBlock) => {
        const block = blockPreview?.id === originalBlock.id ? blockPreview : originalBlock;
        const startAngle = minutesToAngle(timeStringToMinutes(block.startTime));
        const endAngle = startAngle + minutesToAngle(calculateDuration(block.startTime, block.endTime));
        if (getBlockLabelLayout(block, startAngle, endAngle)) return null;
        const fitted = truncateToWidth(block.label, maxLength, (s) => measureTextWidth(s, calloutFontSize, 500, labelFontFamily));
        if (!fitted || fitted.kept < Math.min(block.label.length, MIN_VISIBLE_LABEL_CHARS)) return null;
        return { originalBlock, block, text: fitted.text, midRad: (((startAngle + endAngle) / 2) * Math.PI) / 180 };
      })
      .filter((c) => c !== null)
      .sort((a, b) => a.midRad - b.midRad);

    let previousRad = -Infinity;
    const placed = candidates.flatMap((candidate) => {
      const labelRad = Math.max(candidate.midRad, previousRad + minSeparation);
      if (labelRad - candidate.midRad > maxShift) return [];
      previousRad = labelRad;
      return [{ ...candidate, labelRad }];
    });

    const centerBusy = isCenterBusy;
    const measureCallout = (t: string) => measureTextWidth(t, calloutFontSize, 500, labelFontFamily);
    // How far a callout can run inward along its angle before reaching the center readout
    const roomBeforeCenter = (angle: number) => {
      if (!centerBox) return maxLength;
      const pad = calloutFontSize * 0.35 + 2;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      for (let r = textRadius; r > 0; r -= 1) {
        const px = center + r * cos;
        const py = center + r * sin;
        if (px > centerBox.x - pad && px < centerBox.x + centerBox.width + pad
          && py > centerBox.y - pad && py < centerBox.y + centerBox.height + pad) {
          return Math.max(0, textRadius - r - 2);
        }
      }
      return maxLength;
    };

    return placed.map(({ originalBlock, block, text: fullText, midRad, labelRad }) => {
      const dotAngle = midRad - Math.PI / 2;
      const labelAngle = labelRad - Math.PI / 2;
      const room = Math.min(maxLength, roomBeforeCenter(labelAngle));
      const fitted = room < maxLength ? truncateToWidth(block.label, room, measureCallout) : { text: fullText, kept: block.label.length };
      // Too little of the name left to read: keep just the dot (tapping it still shows the block)
      const text = fitted && fitted.kept >= Math.min(block.label.length, MIN_VISIBLE_LABEL_CHARS) ? fitted.text : null;
      const x = center + textRadius * Math.cos(labelAngle);
      const y = center + textRadius * Math.sin(labelAngle);
      const labelDeg = (labelRad * 180) / Math.PI;
      // Same reading rule as radial labels: right half reads outward, left half inward
      const isRightHalf = labelDeg < 180;
      const rotation = isRightHalf ? labelDeg - 90 : labelDeg + 90;
      const isFocused = hoveredBlock?.id === block.id || activeBlock?.id === block.id || selectedBlock?.id === block.id;

      return (
        <g
          key={`callout-${block.id}`}
          data-callout=""
          data-block-id={block.id}
          opacity={centerBusy && !isFocused ? 0.25 : 1}
          className="transition-opacity"
          style={{ cursor: readOnly ? 'default' : 'pointer' }}
          onClick={() => !readOnly && tapBlock(originalBlock)}
          onMouseEnter={() => canHover && setHoveredBlock(block)}
          onMouseLeave={() => setHoveredBlock(null)}
        >
          <circle
            cx={center + dotRadius * Math.cos(dotAngle)}
            cy={center + dotRadius * Math.sin(dotAngle)}
            r={Math.max(3, calloutFontSize * 0.28)}
            fill={displayColor(block.color, palette)}
          />
          {/* A bare dot is a small target, so give it a finger-sized hit area */}
          {!text && (
            <circle cx={center + dotRadius * Math.cos(dotAngle)} cy={center + dotRadius * Math.sin(dotAngle)} r={12} fill="transparent" />
          )}
          {text && <text
            x={x}
            y={y}
            dy={calloutFontSize * 0.35}
            textAnchor={isRightHalf ? 'end' : 'start'}
            transform={`rotate(${rotation}, ${x}, ${y})`}
            fill="var(--chart-label)"
            fontWeight="500"
            style={{ fontSize: `${calloutFontSize}px` }}
          >
            {text}
          </text>}
        </g>
      );
    });
  };

  const ringSegmentPath = (startAngle: number, endAngle: number) => {
    const span = Math.min(endAngle - startAngle, 359.99);
    const a0 = ((startAngle - 90) * Math.PI) / 180;
    const a1 = ((startAngle + span - 90) * Math.PI) / 180;
    const largeArc = span > 180 ? 1 : 0;
    return `M ${center + innerRadius * Math.cos(a0)} ${center + innerRadius * Math.sin(a0)}
      L ${center + radius * Math.cos(a0)} ${center + radius * Math.sin(a0)}
      A ${radius} ${radius} 0 ${largeArc} 1 ${center + radius * Math.cos(a1)} ${center + radius * Math.sin(a1)}
      L ${center + innerRadius * Math.cos(a1)} ${center + innerRadius * Math.sin(a1)}
      A ${innerRadius} ${innerRadius} 0 ${largeArc} 0 ${center + innerRadius * Math.cos(a0)} ${center + innerRadius * Math.sin(a0)} Z`;
  };

  /**
   * Live mode: wash out time that has already passed. Finished blocks fade completely,
   * the current block fades from its start up to the hand, upcoming blocks stay vivid.
   */
  const getElapsedWash = (block: TimeBlock, startAngle: number) => {
    if (!showNow) return null;
    const start = timeStringToMinutes(block.startTime);
    const duration = calculateDuration(block.startTime, block.endTime);
    const elapsed = (nowMinutes - start + 1440) % 1440;
    if (elapsed < duration) {
      return { path: ringSegmentPath(startAngle, startAngle + minutesToAngle(elapsed)), isPast: false };
    }
    const isPast = start + duration <= 1440 && start + duration <= nowMinutes;
    return isPast ? { path: ringSegmentPath(startAngle, startAngle + minutesToAngle(duration)), isPast: true } : null;
  };

  const renderNowHand = () => {
    if (!showNow) return null;
    const angleRad = ((minutesToAngle(nowMinutes) - 90) * Math.PI) / 180;
    const from = innerRadius - 6;
    const to = radius + tickOuterOffset;
    return (
      <g pointerEvents="none" aria-hidden="true">
        <line
          x1={center + from * Math.cos(angleRad)}
          y1={center + from * Math.sin(angleRad)}
          x2={center + to * Math.cos(angleRad)}
          y2={center + to * Math.sin(angleRad)}
          stroke="#ef4444"
          strokeWidth="2"
          strokeLinecap="round"
        />
        {/* Expanding ring behind the tip reads as "live"; disabled for reduced motion */}
        <circle
          cx={center + to * Math.cos(angleRad)}
          cy={center + to * Math.sin(angleRad)}
          r="3.5"
          fill="#ef4444"
          className="animate-ping motion-reduce:hidden"
          style={{ transformBox: 'fill-box', transformOrigin: 'center' }}
        />
        <circle cx={center + to * Math.cos(angleRad)} cy={center + to * Math.sin(angleRad)} r="3.5" fill="#ef4444" />
      </g>
    );
  };

  const renderTimeBlocks = () => {
    // The selected block draws last so a neighbor can't cover its resize dots. Only selection
    // reorders: moving a node mid-drag would drop its pointer capture.
    const ordered = selectedBlock
      ? [...timeBlocks.filter((block) => block.id !== selectedBlock.id), selectedBlock]
      : timeBlocks;
    return ordered.map((originalBlock) => {
      const index = timeBlocks.indexOf(originalBlock);
      const block = blockPreview?.id === originalBlock.id ? blockPreview : originalBlock;
      const startMinutes = timeStringToMinutes(block.startTime);
      const duration = calculateDuration(block.startTime, block.endTime);

      const startAngle = minutesToAngle(startMinutes);
      const endAngle = minutesToAngle(startMinutes + duration);

      const startAngleRad = ((startAngle - 90) * Math.PI) / 180;
      const endAngleRad = ((endAngle - 90) * Math.PI) / 180;

      const largeArc = endAngle - startAngle > 180 ? 1 : 0;

      const x1 = center + innerRadius * Math.cos(startAngleRad);
      const y1 = center + innerRadius * Math.sin(startAngleRad);
      const x2 = center + radius * Math.cos(startAngleRad);
      const y2 = center + radius * Math.sin(startAngleRad);
      const x3 = center + radius * Math.cos(endAngleRad);
      const y3 = center + radius * Math.sin(endAngleRad);
      const x4 = center + innerRadius * Math.cos(endAngleRad);
      const y4 = center + innerRadius * Math.sin(endAngleRad);

      const path = `
        M ${x1} ${y1}
        L ${x2} ${y2}
        A ${radius} ${radius} 0 ${largeArc} 1 ${x3} ${y3}
        L ${x4} ${y4}
        A ${innerRadius} ${innerRadius} 0 ${largeArc} 0 ${x1} ${y1}
        Z
      `;

      const labelLayout = getBlockLabelLayout(block, startAngle, endAngle);
      const elapsedWash = getElapsedWash(block, startAngle);

      const color = displayColor(block.color, palette);
      // Sketch blocks are a pale wash with hatching, so labels use the regular text color
      const textColor = sketch ? 'var(--chart-label)' : getBlockTextColor(color);
      const isInvalidPreview = blockPreview?.id === block.id && !previewValidation?.valid;
      const sketchStrokes = sketch
        ? sketchPath(path, {
          seed: seedFrom(block.id),
          roughness: 1.1,
          bowing: 1.2,
          stroke: isInvalidPreview ? '#ef4444' : color,
          strokeWidth: 1.8,
          fill: color,
          fillStyle: 'hachure',
          hachureGap: 10,
          hachureAngle: -41,
          fillWeight: 1,
        })
        : null;
      const isHovered = hoveredBlock?.id === block.id || activeBlock?.id === block.id || selectedBlock?.id === block.id;
      const showHandles = isHovered || blockPreview?.id === block.id;
      // Hidden touch handles don't catch drags, so pressing near a block's edge moves it
      const handlesActive = canHover || showHandles;

      return (
        // Hover lives on the group so moving from the block onto its handles keeps them visible
        // data-block-id lets a parent (the schedule board) tell which block a pointer landed on
        // block-enter eases each block in when it first appears (see index.css)
        <g
          key={block.id}
          data-block-id={block.id}
          className="block-enter"
          style={{ animationDelay: `${Math.min(index, 12) * 30}ms`, transformOrigin: `${center}px ${center}px` }}
          onMouseEnter={() => canHover && setHoveredBlock(block)}
          onMouseLeave={() => setHoveredBlock(null)}
        >
          {/* Sketch blocks are see-through washes; this backing hides the hour lines beneath */}
          {sketch && <path d={path} fill="var(--page-bg)" pointerEvents="none" />}
          <path
            d={path}
            fill={color}
            fillOpacity={sketch ? 0.32 : 1}
            stroke={isInvalidPreview ? '#ef4444' : sketch ? 'none' : 'var(--chart-segment)'}
            strokeWidth="2"
            className={readOnly ? 'transition-opacity' : 'cursor-grab active:cursor-grabbing transition-opacity'}
            opacity={isHovered ? 0.85 : 1}
            role={readOnly ? undefined : 'button'}
            tabIndex={readOnly ? undefined : 0}
            aria-label={`${readOnly ? '' : 'Edit '}${block.label}, ${formatTo12Hour(block.startTime)} to ${formatTo12Hour(block.endTime)}`}
            onKeyDown={(event) => {
              if (readOnly) return;
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                onBlockClick(originalBlock);
              }
            }}
            onPointerDown={(event) => startBlockDrag(event, originalBlock, 'move')}
            onMouseDown={(event) => event.stopPropagation()}
            onTouchStart={(event) => event.stopPropagation()}
          />
          {sketchStrokes?.map((stroke, i) => (
            <path key={i} d={stroke.d} fill={stroke.fill ?? 'none'} stroke={stroke.stroke} strokeWidth={stroke.strokeWidth}
              strokeLinecap="round" strokeLinejoin="round" pointerEvents="none"
              // Hatching stays light so labels on top read clearly; the outline stays strong
              opacity={(stroke.kind === 'hatch' ? 0.4 : 1) * (isHovered ? 0.85 : 1)} />
          ))}
          {elapsedWash && (
            <path d={elapsedWash.path} fill="var(--page-bg)" opacity={0.5} pointerEvents="none" />
          )}
          {labelLayout && (
            <g opacity={elapsedWash?.isPast ? 0.75 : 1}>
              {renderBlockLabel(
                block.id,
                labelLayout,
                startAngle,
                endAngle,
                // A washed-out light block turns dark in dark mode, so its dark text switches to the theme color
                elapsedWash?.isPast && textColor !== '#ffffff' ? 'var(--text-primary)' : textColor,
              )}
            </g>
          )}
          {!readOnly && (['start', 'end'] as const).map((edge) => {
            const edgeAngle = edge === 'start' ? startAngleRad : endAngleRad;
            const handleRadius = edge === 'start'
              ? innerRadius + (radius - innerRadius) * 0.25
              : innerRadius + (radius - innerRadius) * 0.75;
            return (
              <g key={edge}
                pointerEvents={handlesActive ? undefined : 'none'}
                onPointerDown={(event) => startBlockDrag(event, originalBlock, edge)}
                onMouseDown={(event) => event.stopPropagation()}
                onTouchStart={(event) => event.stopPropagation()}
                style={{ cursor: 'ew-resize' }}>
                <title>{`Drag to change ${block.label} ${edge} time`}</title>
                <circle cx={center + handleRadius * Math.cos(edgeAngle)} cy={center + handleRadius * Math.sin(edgeAngle)}
                  r={isMobile || !canHover ? 13 : 10} fill="transparent" />
                <circle cx={center + handleRadius * Math.cos(edgeAngle)} cy={center + handleRadius * Math.sin(edgeAngle)}
                  r={isMobile ? 4 : 3} fill="white" stroke={color} strokeWidth="1.5" pointerEvents="none"
                  opacity={showHandles ? 1 : 0} style={{ transition: 'opacity 120ms ease' }} />
              </g>
            );
          })}
        </g>
      );
    });
  };

  const renderDragPreview = () => {
    if (!isDragging || !hasMovedEnough || dragStart === null || dragProgress < 5) return null;

    const startMinutes = dragStart;
    const duration = dragProgress;
    const endMinutesAbsolute = dragStart + duration;

    const startAngle = minutesToAngle(startMinutes);
    const endAngle = minutesToAngle(endMinutesAbsolute);

    const startAngleRad = ((startAngle - 90) * Math.PI) / 180;
    const endAngleRad = ((endAngle - 90) * Math.PI) / 180;

    const largeArc = endAngle - startAngle > 180 ? 1 : 0;

    const x1 = center + innerRadius * Math.cos(startAngleRad);
    const y1 = center + innerRadius * Math.sin(startAngleRad);
    const x2 = center + radius * Math.cos(startAngleRad);
    const y2 = center + radius * Math.sin(startAngleRad);
    const x3 = center + radius * Math.cos(endAngleRad);
    const y3 = center + radius * Math.sin(endAngleRad);
    const x4 = center + innerRadius * Math.cos(endAngleRad);
    const y4 = center + innerRadius * Math.sin(endAngleRad);

    const path = `
      M ${x1} ${y1}
      L ${x2} ${y2}
      A ${radius} ${radius} 0 ${largeArc} 1 ${x3} ${y3}
      L ${x4} ${y4}
      A ${innerRadius} ${innerRadius} 0 ${largeArc} 0 ${x1} ${y1}
      Z
    `;

    return (
      <g className="pointer-events-none">
        <defs>
          <linearGradient id="dragGradient" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#DBEAFE" />
            <stop offset="100%" stopColor="#E9D5FF" />
          </linearGradient>
        </defs>
        <path
          d={path}
          fill="url(#dragGradient)"
          opacity="0.7"
          stroke="#9CA3AF"
          strokeWidth="2"
          strokeDasharray="5,5"
        />
      </g>
    );
  };

  // Center display: drag state > activeBlock/hoveredBlock > resting total > empty
  // Center text stays within this width so it clears the ring and the inner callouts
  const centerTextWidth = innerRadius * 1.3;

  const renderCenterDisplay = () => {
    const totalScheduledMinutes = timeBlocks.reduce(
      (sum, b) => sum + calculateDuration(b.startTime, b.endTime),
      0
    );

    const formatTotalTime = (mins: number) => {
      const h = Math.floor(mins / 60);
      const m = mins % 60;
      if (h === 0) return `${m}m`;
      if (m === 0) return `${h}h`;
      return `${h}h ${m}m`;
    };

    // Drag in progress
    if (isDragging && hasMovedEnough && dragStart !== null && dragProgress >= 5) {
      const startLabel = formatTo12Hour(minutesToTimeString(dragStart));
      const endLabel = formatTo12Hour(
        minutesToTimeString((dragStart + dragProgress) % (24 * 60))
      );
      const durationLabel = formatDuration(dragProgress);
      const timeFontSize = isMobile ? 12 : 14;
      const durationFontSize = isMobile ? 10 : 11;
      return (
        <g pointerEvents="none">
          <text
            x={center}
            y={center - 9}
            textAnchor="middle"
            dominantBaseline="middle"
            fill="#93c5fd"
            fontWeight="600"
            fontSize={timeFontSize}
          >
            {startLabel} → {endLabel}
          </text>
          <text
            x={center}
            y={center + 9}
            textAnchor="middle"
            dominantBaseline="middle"
            fill="var(--chart-tick)"
            fontSize={durationFontSize}
          >
            {durationLabel}
          </text>
        </g>
      );
    }

    // Hovered/active block (segment hover or list hover)
    const displayBlock = blockPreview ?? activeBlock ?? hoveredBlock ?? selectedBlock;
    if (displayBlock) {
      const duration = calculateDuration(displayBlock.startTime, displayBlock.endTime);
      const detailFontSize = isMobile ? 10 : 11;
      const name = fitCenterText(displayBlock.label, isMobile ? 13 : 15, centerTextWidth, 600, labelFontFamily);
      const nameLineHeight = name.fontSize * 1.2;
      // A second name line sits above the first; shift the stack down half a line to stay centered
      const shift = (name.lines.length - 1) * nameLineHeight / 2;
      const overlapNote = blockPreview && !previewValidation?.valid
        ? fitCenterText('Overlaps another block. Move it to a free time.', isMobile ? 9 : 11, centerTextWidth, 400, labelFontFamily)
        : null;
      return (
        <g pointerEvents="none" transform={`translate(0, ${shift})`}>
          {name.lines.map((line, i) => (
            <text
              key={i}
              x={center}
              y={center - 14 - (name.lines.length - 1 - i) * nameLineHeight}
              textAnchor="middle"
              dominantBaseline="middle"
              fill="var(--chart-label)"
              fontWeight="600"
              fontSize={name.fontSize}
            >
              {line}
            </text>
          ))}
          <text
            x={center}
            y={center + 3}
            textAnchor="middle"
            dominantBaseline="middle"
            fill="var(--chart-tick)"
            fontSize={detailFontSize}
          >
            {formatTo12Hour(displayBlock.startTime)} – {formatTo12Hour(displayBlock.endTime)}
          </text>
          <text
            x={center}
            y={center + 17}
            textAnchor="middle"
            dominantBaseline="middle"
            fill="var(--chart-tick)"
            fontSize={detailFontSize}
            opacity="0.7"
          >
            {formatDuration(duration)}
          </text>
          {overlapNote?.lines.map((line, i) => (
            <text key={i} x={center} y={center + 36 + i * overlapNote.fontSize * 1.2} textAnchor="middle" fill="#ef4444" fontSize={overlapNote.fontSize}>
              {line}
            </text>
          ))}
        </g>
      );
    }

    // Live mode at rest: what's happening now, or what's next
    if (showNow && timeBlocks.length > 0) {
      let current: { block: TimeBlock; secondsLeft: number; endMinutes: number } | null = null;
      let next: { block: TimeBlock; minutesUntil: number } | null = null;

      for (const block of timeBlocks) {
        const start = timeStringToMinutes(block.startTime);
        const duration = calculateDuration(block.startTime, block.endTime);
        const elapsed = (nowMinutes - start + 1440) % 1440;
        if (elapsed < duration) {
          current = { block, secondsLeft: Math.ceil((duration - elapsed) * 60), endMinutes: start + duration };
        }
        const minutesUntil = (start - nowMinutes + 1440) % 1440;
        if (minutesUntil > 0 && (!next || minutesUntil < next.minutesUntil)) {
          next = { block, minutesUntil };
        }
      }

      const lines = current
        ? [current.block.label, `${formatCountdown(current.secondsLeft)} left`, `until ${formatClockTime(current.endMinutes)}`]
        : ['Free now', next ? `Next: ${next.block.label}` : '', next ? `in ${formatShortDuration(Math.ceil(next.minutesUntil))}` : ''];
      const detailFontSize = isMobile ? 10 : 12;
      const nameFit = fitCenterText(lines[0], isMobile ? 14 : 16, centerTextWidth, 600, labelFontFamily);
      const nameFontSize = nameFit.fontSize;
      lines[0] = nameFit.lines.length > 1 ? (truncateToWidth(lines[0], centerTextWidth, (t) => measureTextWidth(t, nameFontSize, 600, labelFontFamily))?.text ?? lines[0]) : lines[0];
      if (!current && lines[1]) {
        lines[1] = truncateToWidth(lines[1], centerTextWidth, (t) => measureTextWidth(t, detailFontSize, 400, labelFontFamily))?.text ?? lines[1];
      }

      return (
        <g pointerEvents="none">
          <text x={center} y={center - 16} textAnchor="middle" dominantBaseline="middle" fill="var(--chart-label)" fontWeight="600" fontSize={nameFontSize}>
            {lines[0]}
          </text>
          <text x={center} y={center + 4} textAnchor="middle" dominantBaseline="middle" fill="var(--chart-label)" fontSize={detailFontSize} style={{ fontVariantNumeric: 'tabular-nums' }}>
            {lines[1]}
          </text>
          <text x={center} y={center + 20} textAnchor="middle" dominantBaseline="middle" fill="var(--chart-tick)" fontSize={detailFontSize}>
            {lines[2]}
          </text>
        </g>
      );
    }

    // Resting: total scheduled time
    if (totalScheduledMinutes > 0) {
      const bigFontSize = isMobile ? 20 : 26;
      const smallFontSize = isMobile ? 10 : 12;
      return (
        <g pointerEvents="none">
          <text
            x={center}
            y={center - 9}
            textAnchor="middle"
            dominantBaseline="middle"
            fill="var(--chart-label)"
            fontWeight={sketch ? 700 : 600}
            fontSize={bigFontSize * (sketch ? 1.1 : 1.08)}
            style={{ fontFamily: 'var(--font-display)', fontVariantNumeric: 'tabular-nums' }}
          >
            {formatTotalTime(totalScheduledMinutes)}
          </text>
          <text
            x={center}
            y={center + bigFontSize * 0.65}
            textAnchor="middle"
            dominantBaseline="middle"
            fill="var(--chart-tick)"
            fontSize={smallFontSize}
            opacity="0.7"
          >
            scheduled today
          </text>
        </g>
      );
    }

    return null;
  };

  // Re-measure the resting readout after each render; callouts are dimmed while it's busy, so
  // they keep the resting fit instead of jumping around on every hover
  useLayoutEffect(() => {
    if (isCenterBusy || !centerDisplayRef.current) return;
    const { x, y, width, height } = centerDisplayRef.current.getBBox();
    const next = width > 0 ? { x, y, width, height } : null;
    setCenterBox((previous) => {
      if (!next || !previous) return next === previous ? previous : next;
      const same = Math.abs(previous.x - next.x) < 0.5 && Math.abs(previous.y - next.y) < 0.5
        && Math.abs(previous.width - next.width) < 0.5 && Math.abs(previous.height - next.height) < 0.5;
      return same ? previous : next;
    });
  }, [isCenterBusy, timeBlocks, canvasSize, showNow, nowMinutes, sketch, labelFontFamily]);

  return (
    <div
      className="relative flex-1 flex items-center justify-center overflow-hidden select-none"
      style={hintPadding ? { paddingBottom: hintPadding } : undefined}
    >
      <svg
        ref={svgRef}
        width={canvasSize}
        height={canvasSize}
        viewBox={`0 0 ${canvasSize} ${canvasSize}`}
        className={readOnly ? 'block' : 'cursor-crosshair block'}
        style={{
          maxWidth: '100%',
          height: 'auto',
          maxHeight: '100vh',
          margin: '0 auto',
          touchAction: readOnly ? 'auto' : 'none',
          fontFamily: labelFontFamily,
          userSelect: 'none',
          WebkitUserSelect: 'none',
        }}
        onMouseDown={handleMouseDown}
        onTouchStart={handleTouchStart}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
        onPointerMove={moveBlockDrag}
        onPointerUp={(event) => finishBlockDrag(event)}
        onPointerCancel={(event) => finishBlockDrag(event, true)}
        onLostPointerCapture={(event) => finishBlockDrag(event, true)}
      >
        {/* Background circles (Sketch style draws its own on top of the segments) */}
        {!sketch && (
          <>
            <circle
              cx={center}
              cy={center}
              r={radius}
              fill="none"
              stroke="var(--chart-ring)"
              strokeWidth="2"
            />
            <circle
              cx={center}
              cy={center}
              r={innerRadius}
              fill="none"
              stroke="var(--chart-inner-ring)"
              strokeWidth="2"
            />
          </>
        )}
        {renderHourSegments()}
        {renderHourDividers()}
        {sketch && [
          ...sketchCircle(center, center, radius * 2, { seed: 7, roughness: 0.9, stroke: 'currentColor', strokeWidth: 1.6 }),
          ...sketchCircle(center, center, innerRadius * 2, { seed: 11, roughness: 0.9, stroke: 'currentColor', strokeWidth: 1.4 }),
        ].map((stroke, i) => (
          <path key={`ring-${i}`} d={stroke.d} fill="none" stroke="var(--chart-tick)" strokeWidth={stroke.strokeWidth} strokeLinecap="round" />
        ))}
        {renderHourTicks()}
        {renderTimeBlocks()}
        {renderInnerCallouts()}
        {renderNowHand()}
        {previewCursorTime && (() => {
          const angle = (timeStringToMinutes(previewCursorTime) / (24 * 60)) * 2 * Math.PI - Math.PI / 2;
          const cursorRadius = (radius + innerRadius) / 2;
          return (
            <circle
              cx={center + cursorRadius * Math.cos(angle)}
              cy={center + cursorRadius * Math.sin(angle)}
              r="6"
              fill="#fff"
              stroke="#64748b"
              strokeWidth="2"
              pointerEvents="none"
            />
          );
        })()}
        {renderDragPreview()}
        {renderHourLabels()}

        {/* Empty state affordance */}
        {timeBlocks.length === 0 && !isDragging && (
          <g>
            <text
              x={center}
              y={center - 12}
              textAnchor="middle"
              dominantBaseline="middle"
              fill="var(--chart-label)"
              fontSize={isMobile ? '13' : '15'}
              fontWeight="500"
              opacity="0.7"
            >
              {isMobile ? 'Drag on ring' : 'Click & drag on the ring'}
            </text>
            <text
              x={center}
              y={center + 12}
              textAnchor="middle"
              dominantBaseline="middle"
              fill="var(--chart-tick)"
              fontSize={isMobile ? '11' : '12'}
              opacity="0.6"
            >
              to add time blocks
            </text>
          </g>
        )}

        <g ref={centerDisplayRef} data-center-display="">{renderCenterDisplay()}</g>
      </svg>
      {hintVisible && (
        <p
          className="absolute inset-x-2 m-0 text-center text-gray-500 dark:text-gray-400 pointer-events-none"
          style={{ bottom: hintBottom, fontSize: isMobile ? 11 : 12, lineHeight: `${hintHeight / 2}px` }}
        >
          {canHover ? (
            <>Drag blocks to move · Drag dots to resize<br />Click a block to edit its times</>
          ) : (
            <>Drag blocks to move · Tap a block to resize it<br />Tap it again to edit its times</>
          )}
        </p>
      )}
    </div>
  );
}
