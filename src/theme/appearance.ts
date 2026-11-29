// How the app looks: the block color palette and the Clean / Sketch style.
// Stored per browser and shared through a tiny store so any component can read it.

import { useSyncExternalStore } from 'react';
import { BLOCK_COLORS } from '../constants/colors';

export type PaletteId = 'soft' | 'classic' | 'sunset' | 'earth';

export interface Palette {
  id: PaletteId;
  name: string;
  colors: string[];
}

// Every palette has the same 10 slots in the same order (red, blue, green, yellow, violet,
// orange, lime, pink, sky, purple), so a block keeps its "slot" when the palette changes.
export const PALETTES: Palette[] = [
  {
    id: 'soft',
    name: 'Soft',
    colors: ['#f4a3a3', '#94b8e8', '#8fd1b5', '#f2cf7e', '#bfb0ec', '#f5b98c', '#b5cf87', '#eeaacb', '#8fcde8', '#d3b3ea'],
  },
  {
    id: 'classic',
    name: 'Classic',
    colors: BLOCK_COLORS,
  },
  {
    id: 'sunset',
    name: 'Sunset',
    colors: ['#e76f51', '#457b9d', '#2a9d8f', '#e9c46a', '#8e7dbe', '#f4a261', '#90a955', '#e07a9f', '#5fa8d3', '#b56576'],
  },
  {
    id: 'earth',
    name: 'Earth',
    colors: ['#c26a5a', '#5b7c99', '#6b9e78', '#d4a64a', '#8a7aa8', '#cc8b55', '#8a9a5b', '#c48a9b', '#6fa3b5', '#9b7bb0'],
  },
];

const DEFAULT_PALETTE: PaletteId = 'soft';

// Any palette's color -> its slot, so blocks saved under one palette show in another
const SLOT_BY_COLOR = new Map<string, number>();
for (const palette of PALETTES) {
  palette.colors.forEach((color, slot) => {
    if (!SLOT_BY_COLOR.has(color.toLowerCase())) SLOT_BY_COLOR.set(color.toLowerCase(), slot);
  });
}

export function paletteColors(id: PaletteId): string[] {
  return (PALETTES.find((p) => p.id === id) ?? PALETTES[0]).colors;
}

/** The color a block is drawn with under the given palette. Unknown colors pass through. */
export function displayColor(color: string, id: PaletteId): string {
  const slot = SLOT_BY_COLOR.get(color?.toLowerCase());
  return slot === undefined ? color : paletteColors(id)[slot];
}

export interface Appearance {
  palette: PaletteId;
  sketch: boolean;
}

const STORAGE_KEY = 'appearance';

function load(): Appearance {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
    const palette = PALETTES.some((p) => p.id === parsed.palette) ? parsed.palette : DEFAULT_PALETTE;
    return { palette, sketch: parsed.sketch === true };
  } catch {
    return { palette: DEFAULT_PALETTE, sketch: false };
  }
}

let state: Appearance = typeof window !== 'undefined' ? load() : { palette: DEFAULT_PALETTE, sketch: false };
const listeners = new Set<() => void>();

// Sketch mode swaps fonts through CSS (see index.css), keyed off this attribute
function applyToDocument() {
  if (typeof document === 'undefined') return;
  document.documentElement.toggleAttribute('data-sketch', state.sketch);
  if (state.sketch) document.fonts?.load('16px Kalam').catch(() => {});
}
applyToDocument();

export function setAppearance(patch: Partial<Appearance>) {
  state = { ...state, ...patch };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Storage unavailable; the choice lasts until reload
  }
  applyToDocument();
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useAppearance(): Appearance {
  return useSyncExternalStore(subscribe, () => state, () => state);
}

export const SKETCH_FONT = "'Kalam', 'Comic Sans MS', cursive";
