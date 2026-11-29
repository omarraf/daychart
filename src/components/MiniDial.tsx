import { sketchPath } from '../theme/sketch';

// Three arcs of a tiny dial, used to preview each style and palette
const PREVIEW_SLOTS = [0, 3, 1];
const PREVIEW_ARCS: [number, number][] = [[-80, 20], [30, 120], [140, 250]];

function arcPath(cx: number, cy: number, r: number, inner: number, fromDeg: number, toDeg: number) {
  const rad = (deg: number) => ((deg - 90) * Math.PI) / 180;
  const pt = (radius: number, deg: number) => `${cx + radius * Math.cos(rad(deg))} ${cy + radius * Math.sin(rad(deg))}`;
  const large = toDeg - fromDeg > 180 ? 1 : 0;
  return `M ${pt(inner, fromDeg)} L ${pt(r, fromDeg)} A ${r} ${r} 0 ${large} 1 ${pt(r, toDeg)} L ${pt(inner, toDeg)} A ${inner} ${inner} 0 ${large} 0 ${pt(inner, fromDeg)} Z`;
}

/** A tiny three-block dial for previews (Settings › Appearance, the What's new tour) */
export default function MiniDial({ colors, sketch, size = 44 }: { colors: string[]; sketch: boolean; size?: number }) {
  const c = 22;
  return (
    <svg width={size} height={size} viewBox="0 0 44 44" aria-hidden="true" className="flex-shrink-0">
      <circle cx={c} cy={c} r={19} fill="none" stroke="var(--chart-ring)" strokeWidth={1} />
      {PREVIEW_ARCS.map(([from, to], i) => {
        const color = colors[PREVIEW_SLOTS[i]];
        const d = arcPath(c, c, 19, 10, from, to);
        if (!sketch) return <path key={i} d={d} fill={color} stroke="var(--surface)" strokeWidth={1} />;
        return (
          <g key={i}>
            <path d={d} fill={color} fillOpacity={0.3} />
            {sketchPath(d, { seed: 3 + i, roughness: 0.8, stroke: color, strokeWidth: 1, fill: color, fillStyle: 'hachure', hachureGap: 3, fillWeight: 0.6 }).map((p, j) => (
              <path key={j} d={p.d} fill={p.fill ?? 'none'} stroke={p.stroke} strokeWidth={p.strokeWidth} strokeLinecap="round" />
            ))}
          </g>
        );
      })}
    </svg>
  );
}
