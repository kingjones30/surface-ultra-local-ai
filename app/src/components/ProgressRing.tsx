import { useId } from 'react';
import { motion } from 'framer-motion';
import { motionTokens, palette } from '../theme/tokens';

export function ProgressRing({ pct, size = 92, gradient }: { pct: number; size?: number; gradient?: [string, string] }) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const gid = `ring-${uid}`;
  const r = (size - 12) / 2; const c = 2 * Math.PI * r;
  const clamped = Math.max(0, Math.min(100, pct));
  const [a, b] = gradient ?? [palette.primary, palette.secondary];
  return (
    <svg width={size} height={size} className="ring" role="img" aria-label={`${Math.floor(clamped)}% downloaded`}>
      <defs><linearGradient id={gid} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor={a} /><stop offset="1" stopColor={b} /></linearGradient></defs>
      <circle cx={size / 2} cy={size / 2} r={r} className="ring-bg" />
      <motion.circle cx={size / 2} cy={size / 2} r={r} className="ring-fg" stroke={`url(#${gid})`}
        strokeDasharray={c} initial={false}
        animate={{ strokeDashoffset: c - (c * clamped) / 100 }} transition={{ ease: motionTokens.easeOut, duration: motionTokens.slow }} />
      <text x="50%" y="54%" textAnchor="middle">{Math.floor(clamped)}%</text>
    </svg>
  );
}
