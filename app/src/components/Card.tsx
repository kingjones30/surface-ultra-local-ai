import { motion } from 'framer-motion';
import type { ReactNode } from 'react';
import { fadeUp, hoverLift } from '../theme/motion';

export function Card({ children, className = '', wide, hover, delay = 0, style }: {
  children: ReactNode; className?: string; wide?: boolean; hover?: boolean; delay?: number; style?: React.CSSProperties;
}) {
  return (
    <motion.article
      className={`card${wide ? ' wide' : ''}${hover ? ' hoverable' : ''} ${className}`}
      style={style}
      initial={fadeUp.initial}
      animate={fadeUp.animate}
      transition={{ ...fadeUp.transition, delay }}
      whileHover={hover ? hoverLift : undefined}
    >{children}</motion.article>
  );
}

export function Chip({ children, tone }: { children: ReactNode; tone?: 'ok' | 'warn' | 'muted' | 'hot' }) {
  return <span className={`chip${tone ? ` chip-${tone}` : ''}`}>{children}</span>;
}

export function Badge({ children, tone = 'hot' }: { children: ReactNode; tone?: 'hot' | 'ok' | 'warn' | 'neutral' }) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}

export function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="stat">
      <span className="stat-label">{label}</span>
      <span className="stat-value">{value}</span>
      {hint && <span className="stat-hint">{hint}</span>}
    </div>
  );
}

export function PageHeader({ eyebrow, title, subtitle }: { eyebrow?: string; title: string; subtitle?: string }) {
  return (
    <header className="page-header">
      {eyebrow && <p className="eyebrow">{eyebrow}</p>}
      <h2>{title}</h2>
      {subtitle && <p className="page-desc">{subtitle}</p>}
    </header>
  );
}

export function SectionHeader({ title, desc, eyebrow }: { title: string; desc?: string; eyebrow?: string }) {
  return <PageHeader eyebrow={eyebrow} title={title} subtitle={desc} />;
}

export function PageFooter({ children }: { children: ReactNode }) {
  return <div className="page-foot">{children}</div>;
}

export function EmptyState({ title, text, action }: { title: string; text: string; action?: ReactNode }) {
  return (
    <div className="empty">
      <h3>{title}</h3>
      <p>{text}</p>
      {action}
    </div>
  );
}
