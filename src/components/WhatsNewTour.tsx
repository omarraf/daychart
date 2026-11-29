import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import Modal from 'react-modal';
import MiniDial from './MiniDial';
import { PALETTES, paletteColors, setAppearance, useAppearance, SKETCH_FONT } from '../theme/appearance';

interface WhatsNewTourProps {
  isOpen: boolean;
  onClose: () => void;
  onOpenBoard: () => void;
}

interface Slide {
  title: string;
  body: string;
  art: ReactNode;
  action?: ReactNode;
}

const actionClass =
  'inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm font-medium shadow-none transition-colors';

function Stage({ children }: { children: ReactNode }) {
  return (
    <div className="canvas-dots relative flex h-48 items-center justify-center overflow-hidden" style={{ borderBottom: '1px solid var(--border)' }}>
      {children}
    </div>
  );
}

function BoardArt({ colors, sketch }: { colors: string[]; sketch: boolean }) {
  const cards = [
    { name: 'Weekday', rotate: -4, y: 6, colors },
    { name: 'Weekend', rotate: 0, y: -6, colors: [colors[4], colors[1], colors[8], colors[2]] },
    { name: 'Exams', rotate: 4, y: 6, colors: [colors[5], colors[9], colors[6], colors[3]] },
  ];
  return (
    <div className="flex items-center gap-3">
      {cards.map((card, i) => (
        <div
          key={card.name}
          className="tour-pop rounded-xl border px-2.5 pt-2 pb-2.5"
          style={{
            background: 'var(--surface)',
            borderColor: 'var(--border)',
            transform: `translateY(${card.y}px) rotate(${card.rotate}deg)`,
            boxShadow: '0 6px 18px rgba(0,0,0,0.08)',
            animationDelay: `${120 + i * 90}ms`,
          }}
        >
          <div className="mb-1.5 text-xs font-semibold" style={{ color: 'var(--text-primary)', fontFamily: 'var(--font-display)' }}>
            {card.name}
          </div>
          <MiniDial colors={card.colors} sketch={sketch} size={84} />
        </div>
      ))}
    </div>
  );
}

/**
 * One-time slideshow of new features, shown over the chart. Each slide lets people try the
 * feature in place (open the board, switch to Sketch, pick a palette) instead of hunting for it.
 */
export default function WhatsNewTour({ isOpen, onClose, onOpenBoard }: WhatsNewTourProps) {
  const [index, setIndex] = useState(0);
  const { palette, sketch } = useAppearance();
  const colors = paletteColors(palette);

  const slides: Slide[] = [
    {
      title: 'Meet the Schedule board',
      body: 'See all your schedules side by side. Click one to zoom in and edit it right there, drag blocks between them, and leave sticky notes.',
      art: <BoardArt colors={colors} sketch={sketch} />,
      action: (
        <button
          type="button"
          onClick={() => { onClose(); onOpenBoard(); }}
          className={actionClass}
          style={{ borderColor: 'var(--border)', background: 'var(--surface)', color: 'var(--text-primary)' }}
        >
          Open the board
        </button>
      ),
    },
    {
      title: 'Sketch style',
      body: 'Prefer something hand-drawn? Sketch turns your dial into a doodle. Switch any time in Settings › Appearance.',
      art: (
        <div className="flex items-center gap-8">
          {[false, true].map((isSketch, i) => (
            <div key={String(isSketch)} className="tour-pop flex flex-col items-center gap-2" style={{ animationDelay: `${120 + i * 120}ms` }}>
              <MiniDial colors={colors} sketch={isSketch} size={112} />
              <span
                className="text-sm font-semibold"
                style={{ color: 'var(--text-primary)', fontFamily: isSketch ? SKETCH_FONT : undefined, fontSize: isSketch ? 16 : undefined }}
              >
                {isSketch ? 'Sketch' : 'Clean'}
              </span>
            </div>
          ))}
        </div>
      ),
      action: (
        <div role="radiogroup" aria-label="Style" className="inline-flex rounded-lg border p-0.5" style={{ borderColor: 'var(--border)' }}>
          {[false, true].map((value) => (
            <button
              key={String(value)}
              type="button"
              role="radio"
              aria-checked={sketch === value}
              onClick={() => setAppearance({ sketch: value })}
              className="rounded-md border-none px-3 py-1 text-sm font-medium shadow-none"
              style={{
                background: sketch === value ? 'rgba(37,99,235,0.1)' : 'transparent',
                color: sketch === value ? '#2563eb' : 'var(--text-muted)',
              }}
            >
              {value ? 'Sketch' : 'Clean'}
            </button>
          ))}
        </div>
      ),
    },
    {
      title: 'Pick your colors',
      body: 'Choose from four palettes. Tap one above to try it. Your blocks keep their colors, just in a new shade, everywhere in the app.',
      art: (
        <div className="grid w-full max-w-sm grid-cols-2 gap-2 px-6 pt-4">
          {PALETTES.map((option, i) => (
            <button
              key={option.id}
              type="button"
              onClick={() => setAppearance({ palette: option.id })}
              aria-pressed={palette === option.id}
              className="tour-pop flex flex-col items-stretch gap-1.5 rounded-lg border px-2.5 py-2 shadow-none"
              style={{
                animationDelay: `${100 + i * 70}ms`,
                background: 'var(--surface)',
                borderColor: palette === option.id ? '#2563eb' : 'var(--border)',
                boxShadow: palette === option.id ? '0 0 0 1px #2563eb' : 'none',
              }}
            >
              <span className="text-left text-xs font-medium" style={{ color: 'var(--text-primary)' }}>{option.name}</span>
              <span className="flex gap-0.5">
                {option.colors.map((color) => (
                  <span key={color} className="h-4 flex-1 rounded-sm" style={{ background: color }} />
                ))}
              </span>
            </button>
          ))}
        </div>
      ),
    },
  ];

  const last = index === slides.length - 1;
  const slide = slides[index];

  // Start from the first slide each time it opens
  useEffect(() => {
    if (isOpen) setIndex(0);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'ArrowRight') setIndex((i) => Math.min(i + 1, slides.length - 1));
      if (event.key === 'ArrowLeft') setIndex((i) => Math.max(i - 1, 0));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, slides.length]);

  return (
    <Modal
      isOpen={isOpen}
      onRequestClose={onClose}
      contentLabel="What's new"
      overlayClassName="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/40 backdrop-blur-[2px]"
      className="w-full sm:max-w-md sm:mx-4 flex flex-col rounded-t-2xl sm:rounded-2xl border shadow-2xl outline-none overflow-hidden"
      style={{ content: { background: 'var(--surface)', borderColor: 'var(--border)' } }}
    >
      <div className="relative">
        {/* key restarts the art's entrance animation on every slide */}
        <Stage key={index}>{slide.art}</Stage>
        <span
          className="absolute left-4 top-3 rounded-full px-2 text-[10px] font-semibold uppercase tracking-wide"
          style={{ background: 'rgba(37,99,235,0.1)', color: '#2563eb', lineHeight: '18px' }}
        >
          What's new
        </span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="absolute right-3 top-2.5 rounded-lg border-none bg-transparent p-1.5 shadow-none hover:bg-black/5 dark:hover:bg-white/10"
          style={{ color: 'var(--text-muted)' }}
        >
          <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>

      <div className="px-6 pt-5 pb-5">
        {/* Fixed height so the popup doesn't jump between slides */}
        <div key={index} className="tour-fade min-h-[172px]" aria-live="polite">
          <h2 className="my-0 text-left text-2xl font-semibold" style={{ color: 'var(--text-primary)', fontFamily: 'var(--font-display)' }}>
            {slide.title}
          </h2>
          <p className="mt-2 mb-0 text-sm leading-relaxed" style={{ color: 'var(--text-muted)' }}>{slide.body}</p>
          {slide.action && <div className="mt-4">{slide.action}</div>}
        </div>

        <div className="mt-6 flex items-center justify-between gap-3">
          <div className="flex items-center gap-1.5" aria-label={`Slide ${index + 1} of ${slides.length}`}>
            {slides.map((s, i) => (
              <button
                key={s.title}
                type="button"
                onClick={() => setIndex(i)}
                aria-label={`Go to slide ${i + 1}`}
                className="h-2 rounded-full border-none p-0 shadow-none"
                style={{
                  width: i === index ? 18 : 8,
                  background: i === index ? '#2563eb' : 'var(--border)',
                  transition: 'width 200ms ease, background-color 200ms ease',
                }}
              />
            ))}
          </div>
          <div className="flex items-center gap-2">
            {index > 0 && (
              <button
                type="button"
                onClick={() => setIndex(index - 1)}
                className="rounded-lg border-none bg-transparent px-3 py-2 text-sm font-medium shadow-none hover:bg-black/5 dark:hover:bg-white/10"
                style={{ color: 'var(--text-muted)' }}
              >
                Back
              </button>
            )}
            <button
              type="button"
              onClick={() => (last ? onClose() : setIndex(index + 1))}
              className="rounded-lg border-none bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-none hover:bg-blue-700"
            >
              {last ? 'Done' : 'Next'}
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
