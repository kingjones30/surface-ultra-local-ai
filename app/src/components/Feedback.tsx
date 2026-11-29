import { useEffect, useRef, type ReactNode } from 'react';
import { motion } from 'framer-motion';
import { fade, pop } from '../theme/motion';
import { Icon } from './Icon';

export function Skeleton({ width = '100%', height = 14 }: { width?: string | number; height?: string | number }) {
  return <span className="skeleton" style={{ width, height }} aria-hidden="true" />;
}

export function ProgressBar({ value, label }: { value: number; label?: string }) {
  const clamped = Math.max(0, Math.min(100, value));
  return (
    <div className="progress" role="progressbar" aria-valuenow={Math.round(clamped)} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
      <span style={{ width: `${clamped}%` }} />
    </div>
  );
}

export function Tooltip({ text, children }: { text: string; children: ReactNode }) {
  return (
    <span className="tip">
      {children}
      <span role="tooltip" className="tip-bubble">{text}</span>
    </span>
  );
}

export function Toast({ title, body, children }: { title: string; body?: string; children?: ReactNode }) {
  return (
    <motion.div className="toast update-toast" role="status" initial={{ x: 420, opacity: 0 }} animate={{ x: 0, opacity: 1 }} exit={{ x: 420, opacity: 0 }} transition={{ type: 'spring', stiffness: 260, damping: 28 }}>
      <div><b>{title}</b>{body && <p>{body}</p>}</div>
      {children}
    </motion.div>
  );
}

export function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); close(); return; }
      if (e.key !== 'Tab' || !ref.current) return;
      const items = Array.from(ref.current.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'))
        .filter((el) => !el.hasAttribute('disabled'));
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey, true);
    return () => { document.removeEventListener('keydown', onKey, true); prev?.focus?.(); };
  }, [close]);
  return (
    <div className="modal-root">
      <motion.div className="backdrop" initial={fade.initial} animate={fade.animate} exit={fade.exit} onClick={close} aria-hidden="true" />
      <motion.div ref={ref} className="modal" role="dialog" aria-modal="true" aria-label={title} initial={pop.initial} animate={pop.animate} exit={pop.exit} transition={pop.transition}>
        <div className="drawer-head">
          <h3>{title}</h3>
          <button ref={closeRef} className="ghost icon-btn" onClick={close} aria-label={`Close ${title}`}><Icon name="x" size={18} /></button>
        </div>
        <div className="modal-body">{children}</div>
      </motion.div>
    </div>
  );
}
