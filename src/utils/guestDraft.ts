import type { TimeBlock } from '../types/schedule';

// The chart a signed-out visitor is drawing, kept on this device so it survives
// leaving and coming back, and carried into their account when they sign in.
const GUEST_DRAFT_KEY = 'guestDraft';

export interface GuestDraft {
  name: string;
  timeBlocks: TimeBlock[];
}

const isTimeBlock = (value: unknown): value is TimeBlock => {
  if (!value || typeof value !== 'object') return false;
  const block = value as Record<string, unknown>;
  return (
    typeof block.id === 'string' &&
    typeof block.startTime === 'string' &&
    typeof block.endTime === 'string' &&
    typeof block.label === 'string' &&
    typeof block.color === 'string'
  );
};

export const loadGuestDraft = (): GuestDraft | null => {
  try {
    const raw = localStorage.getItem(GUEST_DRAFT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<GuestDraft>;
    if (!Array.isArray(parsed.timeBlocks)) return null;
    const timeBlocks = parsed.timeBlocks.filter(isTimeBlock).map((block, index) => ({
      ...block,
      order: typeof block.order === 'number' ? block.order : index,
    }));
    if (timeBlocks.length === 0) return null;
    return {
      name: typeof parsed.name === 'string' && parsed.name.trim() ? parsed.name : 'My Schedule',
      timeBlocks,
    };
  } catch {
    return null;
  }
};

export const saveGuestDraft = (draft: GuestDraft) => {
  try {
    if (draft.timeBlocks.length === 0) {
      localStorage.removeItem(GUEST_DRAFT_KEY);
    } else {
      localStorage.setItem(GUEST_DRAFT_KEY, JSON.stringify(draft));
    }
  } catch {
    // Storage unavailable (private mode); the chart just won't survive a reload
  }
};

export const clearGuestDraft = () => {
  try {
    localStorage.removeItem(GUEST_DRAFT_KEY);
  } catch {
    // Storage unavailable
  }
};
