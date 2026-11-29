import { useEffect, useRef, type ReactNode } from 'react';
import { motion } from 'framer-motion';
import { drawerMotion, fade } from '../theme/motion';
import { Icon } from './Icon';

export function Drawer({ title, close, children, wide }: { title: string; close: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); close(); return; }
      if (e.key !== 'Tab' || !ref.current) return;
      const items = Array.from(ref.current.querySelectorAll<HTMLElement>(
        'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')).filter((el) => !el.hasAttribute('disabled') && el.offsetParent !== null);
      if (!items.length) return;
      const first = items[0]; const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey, true);
    return () => { document.removeEventListener('keydown', onKey, true); prev?.focus?.(); };
  }, [close]);

  return (
    <>
      <motion.div className="backdrop" initial={fade.initial} animate={fade.animate} exit={fade.exit} transition={fade.transition} onClick={close} aria-hidden="true" />
      <motion.aside ref={ref} className={`drawer${wide ? ' wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}
        initial={drawerMotion.initial} animate={drawerMotion.animate} exit={drawerMotion.exit} transition={drawerMotion.transition}>
        <div className="drawer-head"><h3>{title}</h3>
          <button ref={closeRef} className="ghost icon-btn" onClick={close} aria-label={`Close ${title}`}><Icon name="x" size={18} /></button></div>
        <div className="drawer-body">{children}</div>
      </motion.aside>
    </>
  );
}
