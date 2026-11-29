import { memo } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { NOTE_FONT_SIZES, NOTE_TINTS } from '../utils/boardLayout';
import type { BoardNote } from '../utils/boardLayout';

interface BoardNoteCardProps {
  note: BoardNote;
  selected: boolean;
  dimmed: boolean;
  zoom: number;
  autoFocus: boolean;
  onPointerDown: (event: ReactPointerEvent<HTMLDivElement>, noteId: string) => void;
  onResizeStart: (event: ReactPointerEvent<HTMLDivElement>, noteId: string) => void;
  onTextChange: (noteId: string, text: string) => void;
  onAutoFocused: () => void;
}

/** A sticky note on the board: drag it by its frame, type in it, resize from the corner */
function BoardNoteCard({
  note,
  selected,
  dimmed,
  zoom,
  autoFocus,
  onPointerDown,
  onResizeStart,
  onTextChange,
  onAutoFocused,
}: BoardNoteCardProps) {
  const tint = NOTE_TINTS[note.color] ?? NOTE_TINTS.yellow;
  const handleSize = Math.max(14, 18 / zoom);
  const ringWidth = Math.max(2, 2.5 / zoom);

  return (
    <div
      data-note-id={note.id}
      onPointerDown={(event) => onPointerDown(event, note.id)}
      className="absolute flex flex-col rounded-xl"
      style={{
        left: note.x,
        top: note.y,
        width: note.w,
        height: note.h,
        zIndex: selected ? 2 : 1,
        background: `linear-gradient(${tint.tint}, ${tint.tint}), var(--surface)`,
        border: `1px solid ${tint.border}`,
        boxShadow: selected
          ? `0 0 0 ${ringWidth}px #2563eb, 0 12px 32px rgba(0,0,0,0.12)`
          : '0 1px 2px rgba(0,0,0,0.05), 0 6px 16px rgba(0,0,0,0.06)',
        opacity: dimmed ? 0.25 : 1,
        pointerEvents: dimmed ? 'none' : 'auto',
        transition: 'opacity 300ms ease',
        cursor: 'grab',
        touchAction: 'none',
      }}
    >
      {/* Grip strip: the easiest place to grab the note */}
      <div className="flex justify-center flex-shrink-0" style={{ height: 18, paddingTop: 6 }} aria-hidden="true">
        <span className="rounded-full" style={{ width: 28, height: 4, background: tint.border }} />
      </div>
      <textarea
        aria-label="Note"
        value={note.text}
        placeholder="Write a note"
        ref={(el) => {
          if (el && autoFocus) {
            onAutoFocused();
            el.focus();
          }
        }}
        onChange={(event) => onTextChange(note.id, event.target.value)}
        className="flex-1 min-h-0 w-full resize-none border-none bg-transparent outline-none font-semibold placeholder:font-normal"
        style={{
          padding: '2px 14px 14px',
          fontSize: NOTE_FONT_SIZES[note.size] ?? NOTE_FONT_SIZES.s,
          lineHeight: 1.25,
          color: 'var(--text-primary)',
          fontFamily: 'var(--font-content)',
          cursor: 'text',
        }}
      />
      <div
        role="presentation"
        onPointerDown={(event) => onResizeStart(event, note.id)}
        className="absolute"
        style={{ right: 0, bottom: 0, width: handleSize, height: handleSize, cursor: 'nwse-resize', touchAction: 'none' }}
      >
        <svg width="100%" height="100%" viewBox="0 0 16 16" aria-hidden="true" style={{ color: tint.border }}>
          <path d="M14 6L6 14M14 10l-4 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      </div>
    </div>
  );
}

export default memo(BoardNoteCard);
