import { useEffect, useRef } from 'react';

export type OrbMode = 'idle' | 'listening' | 'thinking' | 'speaking';

const BARS = 28;

export function Orb({ mode, levelRef, binsRef }: {
  mode: OrbMode;
  levelRef: { current: number };
  binsRef: { current: number[] };
}) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let frame = 0;
    const draw = () => {
      const el = root.current;
      if (el) {
        el.style.setProperty('--level', levelRef.current.toFixed(3));
        const bars = el.querySelectorAll<HTMLElement>('[data-bar]');
        const bins = binsRef.current;
        bars.forEach((bar, index) => {
          const value = bins[index] ?? 0;
          bar.style.transform = `scaleY(${Math.max(0.08, value)})`;
        });
      }
      const live = mode === 'listening' || mode === 'speaking';
      if (!reduced || live) frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [binsRef, levelRef, mode]);
  return (
    <div ref={root} className={`voice-orb voice-orb-${mode}`} aria-hidden="true">
      <span className="voice-orb-glow" />
      <span className="voice-orb-core" />
      <span className="voice-wave">
        {Array.from({ length: BARS }, (_, index) => <span key={index} data-bar="" />)}
      </span>
    </div>
  );
}
