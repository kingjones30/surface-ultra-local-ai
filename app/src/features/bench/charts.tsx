import type { CompareBar, HistoryPoint } from '../../../electron/features/bench/series';
import { benchCopy } from './copy';

const COLORS = ['var(--accent)', 'var(--a2)', 'var(--a3)'];

export function HistoryChart({ series }: { series: { name: string; points: HistoryPoint[] }[] }) {
  const drawn = series.filter((line) => line.points.length > 0);
  if (!drawn.length) return <p className="muted">{benchCopy.empty}</p>;
  const all = drawn.flatMap((line) => line.points);
  const minX = Math.min(...all.map((point) => point.at));
  const maxX = Math.max(...all.map((point) => point.at));
  const maxY = Math.max(...all.map((point) => point.value), 0);
  const w = 640;
  const h = 220;
  const pad = 36;
  const spanX = maxX - minX || 1;
  const spanY = maxY || 1;
  const xOf = (at: number) => pad + ((at - minX) / spanX) * (w - pad * 2);
  const yOf = (value: number) => h - pad - (value / spanY) * (h - pad * 2);
  return (
    <div className="bench-chart">
      <svg viewBox={`0 0 ${w} ${h}`} role="img" aria-label={benchCopy.history}>
        <line x1={pad} y1={h - pad} x2={w - 16} y2={h - pad} stroke="var(--line)" />
        <line x1={pad} y1={16} x2={pad} y2={h - pad} stroke="var(--line)" />
        <text x={pad + 6} y={20} fill="var(--muted)" fontSize="12">{maxY.toFixed(0)} {benchCopy.gen}</text>
        {drawn.map((line, index) => {
          const color = COLORS[index % COLORS.length];
          const d = line.points.map((point, i) => `${i === 0 ? 'M' : 'L'}${xOf(point.at).toFixed(1)} ${yOf(point.value).toFixed(1)}`).join(' ');
          return (
            <g key={line.name}>
              {line.points.length > 1 && <path d={d} fill="none" stroke={color} strokeWidth="2.4" strokeLinejoin="round" strokeLinecap="round" />}
              {line.points.map((point) => <circle key={`${line.name}-${point.at}`} cx={xOf(point.at)} cy={yOf(point.value)} r="3.5" fill={color} />)}
            </g>
          );
        })}
      </svg>
      <div className="bench-legend">
        {drawn.map((line, index) => <span key={line.name}><i className="bench-swatch" style={{ background: COLORS[index % COLORS.length] }} />{line.name}</span>)}
      </div>
    </div>
  );
}

export function CompareChart({ rows, kind }: { rows: CompareBar[]; kind: string }) {
  const usable = rows.filter((row) => row.measured !== null || row.documented !== null);
  if (!usable.length) return <p className="muted">{benchCopy.empty}</p>;
  const max = Math.max(...usable.flatMap((row) => [row.measured ?? 0, row.documented ?? 0]), 0);
  const span = max || 1;
  const groupW = 148;
  const w = Math.max(320, usable.length * groupW + 24);
  const h = 240;
  const base = 200;
  const bar = (value: number | null, x: number, documented: boolean) => {
    if (value === null) return null;
    const height = (value / span) * 150;
    return <rect x={x} y={base - height} width="28" height={Math.max(height, 0)} rx="6" fill={documented ? 'var(--a2)' : 'var(--accent)'} />;
  };
  return (
    <div className="bench-chart">
      <svg viewBox={`0 0 ${w} ${h}`} role="img" aria-label={`${benchCopy.compare}: ${kind}`}>
        <line x1={16} y1={base} x2={w - 8} y2={base} stroke="var(--line)" />
        {usable.map((row, index) => {
          const x = 24 + index * groupW;
          return (
            <g key={row.recipe}>
              {bar(row.measured, x, false)}
              {bar(row.documented, x + 36, true)}
              {row.measured !== null && <text x={x} y={base - (row.measured / span) * 150 - 6} fill="var(--text)" fontSize="11">{row.measured}</text>}
              {row.documented !== null && <text x={x + 36} y={base - (row.documented / span) * 150 - 6} fill="var(--muted)" fontSize="11">{row.documented}</text>}
              <text x={x} y={222} fill="var(--muted)" fontSize="11">{row.recipe.length > 22 ? `${row.recipe.slice(0, 20)}…` : row.recipe}</text>
            </g>
          );
        })}
      </svg>
      <div className="bench-legend">
        <span><i className="bench-swatch" style={{ background: 'var(--accent)' }} />{benchCopy.thisPc}</span>
        <span><i className="bench-swatch" style={{ background: 'var(--a2)' }} />{benchCopy.documented}</span>
      </div>
    </div>
  );
}
