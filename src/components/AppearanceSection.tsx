import { PanelSection } from './PanelUI';
import { PALETTES, setAppearance, useAppearance, SKETCH_FONT } from '../theme/appearance';
import MiniDial from './MiniDial';

const optionClass = 'flex items-center gap-3 w-full text-left rounded-xl border px-3 py-2.5 shadow-none transition-colors';

function optionStyle(selected: boolean) {
  return {
    borderColor: selected ? '#2563eb' : 'var(--border)',
    boxShadow: selected ? '0 0 0 1px #2563eb' : 'none',
    background: selected ? 'rgba(37,99,235,0.05)' : 'var(--surface)',
  };
}

/** Settings › Appearance: Clean or Sketch style, and the block color palette */
export default function AppearanceSection() {
  const { palette, sketch } = useAppearance();
  const colors = PALETTES.find((p) => p.id === palette)?.colors ?? PALETTES[0].colors;

  return (
    <PanelSection title="Appearance" description="Saved on this device.">
      <div className="space-y-5">
        <div role="radiogroup" aria-label="Style" className="grid grid-cols-2 gap-2">
          {([
            { value: false, name: 'Clean', hint: 'Crisp shapes' },
            { value: true, name: 'Sketch', hint: 'Hand-drawn' },
          ]).map((option) => (
            <button
              key={option.name}
              type="button"
              role="radio"
              aria-checked={sketch === option.value}
              onClick={() => setAppearance({ sketch: option.value })}
              className={optionClass}
              style={optionStyle(sketch === option.value)}
            >
              <MiniDial colors={colors} sketch={option.value} />
              <span className="min-w-0">
                <span
                  className="block text-sm font-semibold"
                  style={{ color: 'var(--text-primary)', fontFamily: option.value ? SKETCH_FONT : undefined, fontSize: option.value ? 16 : undefined }}
                >
                  {option.name}
                </span>
                <span className="block text-xs" style={{ color: 'var(--text-muted)' }}>{option.hint}</span>
              </span>
            </button>
          ))}
        </div>

        <div role="radiogroup" aria-label="Block colors" className="space-y-2">
          {PALETTES.map((option) => (
            <button
              key={option.id}
              type="button"
              role="radio"
              aria-checked={palette === option.id}
              onClick={() => setAppearance({ palette: option.id })}
              className={optionClass}
              style={optionStyle(palette === option.id)}
            >
              <span className="w-16 flex-shrink-0 text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
                {option.name}
              </span>
              <span className="flex flex-1 min-w-0 gap-1">
                {option.colors.map((color) => (
                  <span key={color} className="h-5 flex-1 rounded-md" style={{ background: color, minWidth: 8 }} />
                ))}
              </span>
            </button>
          ))}
        </div>
      </div>
    </PanelSection>
  );
}
