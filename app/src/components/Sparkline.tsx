import { useId } from 'react';

/** Inline chart of real samples. Fewer than two readings stays empty. */
export function Sparkline({ values, label }: { values: number[]; label?: string }) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  if (values.length < 2) return <span className="spark-empty">{label ?? 'No readings yet'}</span>;
  const w = 128;
  const h = 36;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const d = values.map((value, index) => {
    const x = (index / (values.length - 1)) * (w - 4) + 2;
    const y = h - 3 - ((value - min) / span) * (h - 8);
    return `${index === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`;
  }).join(' ');
  return (
    <svg className="spark" width={w} height={h} viewBox={`0 0 ${w} ${h}`} role="img" aria-label={label ?? 'Recent readings'}>
      <defs>
        <linearGradient id={`spark-${uid}`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="var(--accent)" />
          <stop offset="1" stopColor="var(--a2)" />
        </linearGradient>
      </defs>
      <path d={d} fill="none" stroke={`url(#spark-${uid})`} strokeWidth="2.2" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}
