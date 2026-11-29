// Hand-drawn rendering for Sketch style, built on rough.js (the library behind Excalidraw).
// Shapes are generated as plain SVG path data so React can render them like any other path.

import rough from 'roughjs';
import type { Options } from 'roughjs/bin/core';

const generator = rough.generator();

export interface SketchPath {
  /** outline: the shape's edge; hatch: the fill lines; fill: a solid fill */
  kind: 'outline' | 'hatch' | 'fill';
  d: string;
  stroke: string;
  strokeWidth: number;
  fill?: string;
}

// Rough shapes are random; a fixed seed per shape keeps them from wobbling on every render.
// Results are cached because blocks re-render often while dragging.
const cache = new Map<string, SketchPath[]>();

export function seedFrom(text: string): number {
  let hash = 0;
  for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) | 0;
  return (Math.abs(hash) % 2147483646) + 1;
}

function remember(key: string, make: () => SketchPath[]): SketchPath[] {
  const hit = cache.get(key);
  if (hit) return hit;
  if (cache.size > 600) cache.clear();
  const value = make();
  cache.set(key, value);
  return value;
}

function toPaths(drawable: ReturnType<typeof generator.path>): SketchPath[] {
  const { options } = drawable;
  return drawable.sets.map((set) => {
    const d = generator.opsToPath(set);
    if (set.type === 'fillSketch') {
      return { kind: 'hatch' as const, d, stroke: options.fill ?? options.stroke, strokeWidth: options.fillWeight > 0 ? options.fillWeight : options.strokeWidth / 2 };
    }
    if (set.type === 'fillPath') {
      return { kind: 'fill' as const, d, stroke: 'none', strokeWidth: 0, fill: options.fill };
    }
    return { kind: 'outline' as const, d, stroke: options.stroke, strokeWidth: options.strokeWidth };
  });
}

export function sketchPath(d: string, options: Options): SketchPath[] {
  return remember(`p|${d}|${JSON.stringify(options)}`, () => toPaths(generator.path(d, options)));
}

export function sketchCircle(cx: number, cy: number, diameter: number, options: Options): SketchPath[] {
  return remember(`c|${cx}|${cy}|${diameter}|${JSON.stringify(options)}`, () =>
    toPaths(generator.circle(cx, cy, diameter, options)),
  );
}
