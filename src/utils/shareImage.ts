// Builds the shareable PNG of a schedule: title, the dial, a legend of every block, and the
// DayChart mark, on the dotted paper background. Square suits feeds, Story suits stories.
//
// The image is an SVG rasterized through <img>, which can't see the page's CSS or web fonts.
// So the dial is rendered fresh at a fixed size, every var(--token) is swapped for its current
// value, and the fonts and logo are embedded as data URLs.

import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import CircularChart from '../components/CircularChart';
import type { TimeBlock } from '../types/schedule';
import { calculateDuration, formatTo12Hour, sortTimeBlocks } from './timeUtils';
import { displayColor, type PaletteId } from '../theme/appearance';

export type ShareFormat = 'square' | 'story';

export interface ShareImage {
  blob: Blob;
  url: string;
  filename: string;
  width: number;
  height: number;
}

interface Box { x: number; y: number; w: number; h: number }

interface Layout {
  width: number;
  height: number;
  /** PNG pixels per layout unit */
  scale: number;
  pad: number;
  titleSize: number;
  titleY: number;
  subtitleY: number;
  dial: Box;
  legend: Box;
  legendColumns: number;
  footerY: number;
  footerAlign: 'start' | 'middle';
}

// Square: dial left, legend right. Story: dial on top, legend below in two columns. Both 1080px wide.
const LAYOUTS: Record<ShareFormat, Layout> = {
  square: {
    width: 800, height: 800, scale: 1.35, pad: 44,
    titleSize: 36, titleY: 84, subtitleY: 116,
    dial: { x: 0, y: 150, w: 520, h: 520 },
    legend: { x: 508, y: 150, w: 252, h: 560 },
    legendColumns: 1,
    footerY: 756, footerAlign: 'start',
  },
  story: {
    width: 720, height: 1280, scale: 1.5, pad: 44,
    titleSize: 44, titleY: 128, subtitleY: 164,
    dial: { x: 0, y: 170, w: 720, h: 720 },
    legend: { x: 44, y: 900, w: 632, h: 290 },
    legendColumns: 2,
    footerY: 1228, footerAlign: 'middle',
  },
};

// Busy square schedules trade some dial size for a wider, taller legend so names aren't cut off
function layoutFor(format: ShareFormat, blockCount: number): Layout {
  const base = LAYOUTS[format];
  if (format !== 'square' || blockCount <= 9) return base;
  return {
    ...base,
    dial: { x: 0, y: 175, w: 460, h: 460 },
    legend: { x: 444, y: 140, w: 316, h: 590 },
  };
}

const NS = 'http://www.w3.org/2000/svg';
const FONT_CSS_URL =
  'https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700&family=Fraunces:opsz,wght@9..144,600&family=Kalam:wght@400;700&display=swap';

// ─── Embedded resources (fetched once, then cached) ───

function toDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

let fontCssPromise: Promise<string> | null = null;

/** @font-face rules for the app's fonts (latin only), with the font files inlined */
function embeddedFontCss(): Promise<string> {
  fontCssPromise ??= (async () => {
    const css = await (await fetch(FONT_CSS_URL)).text();
    const rules = [...css.matchAll(/\/\*\s*([\w-]+)\s*\*\/\s*(@font-face\s*\{[^}]*\})/g)]
      .filter((match) => match[1] === 'latin')
      .map((match) => match[2]);
    const inlined = await Promise.all(
      rules.map(async (rule) => {
        const url = rule.match(/url\(([^)]+)\)/)?.[1]?.replace(/['"]/g, '');
        if (!url) return rule;
        const data = await toDataUrl(await (await fetch(url)).blob());
        return rule.replace(/url\([^)]+\)/, `url(${data})`);
      }),
    );
    return inlined.join('\n');
  })().catch(() => {
    fontCssPromise = null; // offline: fall back to system fonts, try again next time
    return '';
  });
  return fontCssPromise;
}

let logoPromise: Promise<string | null> | null = null;
function logoDataUrl(): Promise<string | null> {
  logoPromise ??= fetch('/favicon.svg')
    .then((res) => res.blob())
    .then(toDataUrl)
    .catch(() => null);
  return logoPromise;
}

// ─── Helpers ───

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/** Swap var(--token) for its current value in every attribute, including style */
function resolveVars(el: Element) {
  for (const attr of Array.from(el.attributes)) {
    if (attr.value.includes('var(')) {
      attr.value = attr.value.replace(/var\((--[\w-]+)\)/g, (_, name: string) => cssVar(name) || 'currentColor');
    }
  }
  for (const child of Array.from(el.children)) resolveVars(child);
}

function el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>, text?: string) {
  const node = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  if (text !== undefined) node.textContent = text;
  return node;
}

let measureCtx: CanvasRenderingContext2D | null = null;
function fitText(text: string, font: string, maxWidth: number): string {
  measureCtx ??= document.createElement('canvas').getContext('2d');
  if (!measureCtx) return text;
  measureCtx.font = font;
  if (measureCtx.measureText(text).width <= maxWidth) return text;
  let kept = text.length;
  while (kept > 1 && measureCtx.measureText(`${text.slice(0, kept).trimEnd()}…`).width > maxWidth) kept--;
  return `${text.slice(0, kept).trimEnd()}…`;
}

function formatTotal(minutes: number) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m}m`;
  return m ? `${h}h ${m}m` : `${h}h`;
}

/** Renders a read-only dial off screen at the given size and returns a copy of its SVG */
function renderDial(blocks: TimeBlock[], size: number): SVGSVGElement | null {
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:-10000px;top:0;width:1600px;height:1600px;pointer-events:none;';
  document.body.appendChild(host);
  const root = createRoot(host);
  try {
    // The dial's SVG is about 1.17× its ring size (room for hour labels)
    flushSync(() => {
      root.render(
        createElement(CircularChart, {
          timeBlocks: blocks,
          readOnly: true,
          detailed: true,
          showHint: false,
          previewSize: Math.round(size / 1.17),
          onBlockCreated: () => {},
          onBlockClick: () => {},
          onBlockChanged: () => {},
        }),
      );
    });
    const svg = host.querySelector('svg');
    return svg ? (svg.cloneNode(true) as SVGSVGElement) : null;
  } finally {
    root.unmount();
    host.remove();
  }
}

// ─── Main ───

export async function renderShareImage(options: {
  blocks: TimeBlock[];
  scheduleName: string;
  format: ShareFormat;
  palette: PaletteId;
}): Promise<ShareImage> {
  const { blocks, scheduleName, format, palette } = options;
  const L = layoutFor(format, blocks.length);
  const [fontCss, logo] = await Promise.all([embeddedFontCss(), logoDataUrl()]);
  if (document.fonts?.ready) await document.fonts.ready;

  const fontBody = `'DM Sans', system-ui, -apple-system, sans-serif`;
  const fontDisplay = cssVar('--font-display') || `'Fraunces', Georgia, serif`;
  const contentFont = cssVar('--font-content');
  const fontLegend = contentFont && contentFont !== 'inherit' ? contentFont : fontBody;
  const textPrimary = cssVar('--text-primary');
  const textMuted = cssVar('--text-muted');

  const svg = el('svg', { xmlns: NS, width: L.width, height: L.height, viewBox: `0 0 ${L.width} ${L.height}` });
  if (fontCss) {
    const style = el('style', {});
    style.textContent = fontCss;
    svg.appendChild(style);
  }

  // Dotted paper
  const defs = el('defs', {});
  const pattern = el('pattern', { id: 'dots', width: 22, height: 22, patternUnits: 'userSpaceOnUse' });
  pattern.appendChild(el('circle', { cx: 11, cy: 11, r: 1.2, fill: cssVar('--canvas-dot') }));
  defs.appendChild(pattern);
  svg.appendChild(defs);
  svg.appendChild(el('rect', { width: L.width, height: L.height, fill: cssVar('--page-bg') }));
  svg.appendChild(el('rect', { width: L.width, height: L.height, fill: 'url(#dots)' }));

  // Title and summary
  const sorted = sortTimeBlocks(blocks);
  const total = sorted.reduce((sum, b) => sum + calculateDuration(b.startTime, b.endTime), 0);
  const title = scheduleName.trim() || 'My Schedule';
  const titleFont = `600 ${L.titleSize}px ${fontDisplay}`;
  svg.appendChild(el('text', {
    x: L.pad, y: L.titleY, fill: textPrimary, 'font-family': fontDisplay, 'font-size': L.titleSize, 'font-weight': 600,
  }, fitText(title, titleFont, L.width - L.pad * 2)));
  svg.appendChild(el('text', {
    x: L.pad, y: L.subtitleY, fill: textMuted, 'font-family': fontBody, 'font-size': 16, 'font-weight': 500,
  }, `${formatTotal(total)} planned · ${sorted.length} block${sorted.length === 1 ? '' : 's'}`));

  // The dial, drawn at its real size so labels stay legible
  const dial = renderDial(blocks, L.dial.w);
  if (dial) {
    resolveVars(dial);
    // The summary line already gives the total, and small labels inside the ring would collide with it
    if (dial.querySelector('[data-callout]')) dial.querySelector('[data-center-display]')?.remove();
    for (const attr of ['class', 'style', 'width', 'height']) dial.removeAttribute(attr);
    const fontFamily = getComputedStyle(document.body).fontFamily;
    dial.setAttribute('font-family', contentFont && contentFont !== 'inherit' ? contentFont : fontFamily);
    dial.setAttribute('x', String(L.dial.x));
    dial.setAttribute('y', String(L.dial.y));
    dial.setAttribute('width', String(L.dial.w));
    dial.setAttribute('height', String(L.dial.h));
    svg.appendChild(dial);
  }

  // Legend: every block with its time, since short blocks get cut off on the dial
  if (sorted.length > 0) {
    const { x, y, w, h } = L.legend;
    const cols = L.legendColumns;
    const gutter = 20;
    const colW = (w - 32 - gutter * (cols - 1)) / cols;
    const perCol = Math.ceil(sorted.length / cols);
    const rowH = Math.min(46, (h - 32) / perCol);
    const twoLines = rowH >= 34;
    const shown = rowH >= 22 ? sorted : sorted.slice(0, Math.floor((h - 32) / 22) * cols - 1);
    const rows = shown.length < sorted.length ? Math.ceil((shown.length + 1) / cols) : perCol;
    const finalRowH = Math.max(22, Math.min(rowH, (h - 32) / rows));
    const cardH = Math.min(h, 32 + rows * finalRowH);
    const cardY = format === 'square' ? L.dial.y + L.dial.h / 2 - cardH / 2 : y;

    svg.appendChild(el('rect', {
      x, y: cardY, width: w, height: cardH, rx: 18,
      fill: cssVar('--surface'), stroke: cssVar('--border'), 'stroke-width': 1,
    }));

    const nameSize = !twoLines ? 13 : finalRowH >= 42 ? 15 : 14;
    const timeSize = finalRowH >= 42 ? 12.5 : 12;
    shown.forEach((block, i) => {
      const col = Math.floor(i / rows);
      const row = i % rows;
      const rx = x + 16 + col * (colW + gutter);
      const ry = cardY + 16 + row * finalRowH;
      const duration = calculateDuration(block.startTime, block.endTime);
      const time = `${formatTo12Hour(block.startTime)} – ${formatTo12Hour(block.endTime)}`;
      const midY = ry + finalRowH / 2;
      svg.appendChild(el('circle', {
        cx: rx + 6, cy: twoLines ? midY - 7 : midY, r: 5.5, fill: displayColor(block.color, palette),
      }));
      const nameFont = `600 ${nameSize}px ${fontLegend}`;
      if (twoLines) {
        svg.appendChild(el('text', {
          x: rx + 20, y: midY - 2, fill: textPrimary, 'font-family': fontLegend, 'font-size': nameSize, 'font-weight': 600,
        }, fitText(block.label, nameFont, colW - 24)));
        svg.appendChild(el('text', {
          x: rx + 20, y: midY + 15, fill: textMuted, 'font-family': fontBody, 'font-size': timeSize,
        }, fitText(`${time} · ${formatTotal(duration)}`, `400 ${timeSize}px ${fontBody}`, colW - 24)));
      } else {
        svg.appendChild(el('text', {
          x: rx + 20, y: midY + 4.5, fill: textPrimary, 'font-family': fontLegend, 'font-size': nameSize, 'font-weight': 600,
        }, fitText(block.label, nameFont, colW - 24)));
      }
    });
    if (shown.length < sorted.length) {
      const i = shown.length;
      svg.appendChild(el('text', {
        x: x + 16 + Math.floor(i / rows) * (colW + gutter) + 20,
        y: cardY + 16 + (i % rows) * finalRowH + finalRowH / 2 + 4.5,
        fill: textMuted, 'font-family': fontBody, 'font-size': 13, 'font-weight': 500,
      }, `+${sorted.length - shown.length} more`));
    }
  }

  // DayChart mark
  const brand = el('g', {});
  const brandText = 'daychart.fyi';
  const brandSize = 16;
  const logoSize = 22;
  measureCtx ??= document.createElement('canvas').getContext('2d');
  if (measureCtx) measureCtx.font = `600 ${brandSize}px ${fontBody}`;
  const textW = measureCtx?.measureText(brandText).width ?? 100;
  const groupW = (logo ? logoSize + 8 : 0) + textW;
  const startX = L.footerAlign === 'middle' ? (L.width - groupW) / 2 : L.pad;
  if (logo) {
    brand.appendChild(el('image', { href: logo, x: startX, y: L.footerY - logoSize / 2 - 5, width: logoSize, height: logoSize }));
  }
  brand.appendChild(el('text', {
    x: startX + (logo ? logoSize + 8 : 0), y: L.footerY, fill: textPrimary, opacity: 0.75,
    'font-family': fontBody, 'font-size': brandSize, 'font-weight': 600,
  }, brandText));
  svg.appendChild(brand);

  // Rasterize
  const svgUrl = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml;charset=utf-8' }));
  try {
    const img = new Image();
    img.src = svgUrl;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(L.width * L.scale);
    canvas.height = Math.round(L.height * L.scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable');
    ctx.scale(L.scale, L.scale);
    ctx.drawImage(img, 0, 0, L.width, L.height);
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG export failed'))), 'image/png'),
    );
    const slug = title.replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'schedule';
    return {
      blob,
      url: URL.createObjectURL(blob),
      filename: `${slug}-${format}.png`,
      width: canvas.width,
      height: canvas.height,
    };
  } finally {
    URL.revokeObjectURL(svgUrl);
  }
}
