import { motion } from 'framer-motion';
import type { ReactNode } from 'react';

export function Card({ children, className = '', wide, hover, delay = 0, style }: {
  children: ReactNode; className?: string; wide?: boolean; hover?: boolean; delay?: number; style?: React.CSSProperties;
}) {
  return (
    <motion.article
      className={`card${wide ? ' wide' : ''}${hover ? ' hoverable' : ''} ${className}`}
      style={style}
      initial={{ opacity: 0, y: 18 }} animate={{ opacity: 1, y: 0 }} transition={{ delay, duration: 0.35, ease: 'easeOut' }}
      whileHover={hover ? { y: -5 } : undefined}
    >{children}</motion.article>
  );
}
export function Chip({ children, tone }: { children: ReactNode; tone?: 'ok' | 'warn' | 'muted' }) {
  return <span className={`chip${tone ? ` chip-${tone}` : ''}`}>{children}</span>;
}
export function SectionHeader({ title, desc }: { title: string; desc?: string }) {
  return <div className="section-head"><h2>{title}</h2>{desc && <p className="page-desc">{desc}</p>}</div>;
}
export function PageFooter({ children }: { children: ReactNode }) {
  return <div className="page-foot">{children}</div>;
}
