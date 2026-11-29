import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { invoke, preview } from '../../bridge';
import { Button } from '../../components/Button';
import { useShell } from '../shell';
import { TOUR_EVENT, rememberTourLocal, tourSeenLocal } from './bus';
import { tourCopy as copy } from './copy';

interface Rect { top: number; left: number; width: number; height: number }

const css = `
.tour-shade{position:fixed;background:rgba(7,9,20,.72);z-index:70}
.tour-ring{position:fixed;z-index:71;border-radius:14px;box-shadow:0 0 0 2px var(--a2),0 0 24px rgba(34,224,255,.45);pointer-events:none}
.tour-card{position:fixed;z-index:72;width:min(380px,92vw);background:var(--drawer-bg);border:1px solid var(--line);border-radius:16px;padding:16px 18px;box-shadow:var(--shadow)}
.tour-replay{position:static;margin-top:16px;width:min(420px,100%)}
`;

function targetRect(title: string): Rect | null {
  const labels = document.querySelectorAll('.nav-label');
  for (const label of labels) {
    if (label.textContent === title) {
      const button = label.closest('button');
      if (!button) return null;
      const box = button.getBoundingClientRect();
      return { top: box.top - 4, left: box.left - 4, width: box.width + 8, height: box.height + 8 };
    }
  }
  return null;
}

export function TourOverlay() {
  const shell = useShell();
  const [step, setStep] = useState<number | null>(null);
  const [rect, setRect] = useState<Rect | null>(null);

  const finish = useCallback((seen: boolean) => {
    setStep(null);
    rememberTourLocal(seen);
    if (!preview) void invoke('tour:set', { seen }).catch(() => undefined);
  }, []);

  const start = useCallback(() => setStep(0), []);

  useEffect(() => {
    let cancel = false;
    const boot = async () => {
      let seen = tourSeenLocal();
      if (!preview) {
        try { const remote = await invoke<{ seen: boolean }>('tour:get'); seen = seen || remote.seen; } catch { /* local memory still counts */ }
      }
      if (!cancel && !seen) setStep(0);
    };
    void boot();
    const onReplay = () => start();
    window.addEventListener(TOUR_EVENT, onReplay);
    return () => { cancel = true; window.removeEventListener(TOUR_EVENT, onReplay); };
  }, [start]);

  useEffect(() => {
    if (step === null) return undefined;
    const measure = () => setRect(targetRect(copy.steps[step].target));
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [step]);

  const [replaySlot, setReplaySlot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (shell.page !== 'settings' || step !== null) {
      setReplaySlot(null);
      return undefined;
    }
    // The settings page mounts after the page transition, so the slot is not in the document on the first effect.
    let cancel = false;
    let frame = 0;
    const started = performance.now();
    const look = () => {
      if (cancel) return;
      const slot = document.getElementById('tour-replay-slot');
      if (slot || performance.now() - started > 1200) {
        setReplaySlot(slot);
        return;
      }
      frame = window.requestAnimationFrame(look);
    };
    look();
    return () => {
      cancel = true;
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [shell.page, step]);

  const current = step === null ? null : copy.steps[step];
  const cardStyle = rect
    ? { top: Math.min(rect.top + rect.height + 12, window.innerHeight - 220), left: Math.min(rect.left, window.innerWidth - 400) }
    : { top: '18vh', left: '50%', transform: 'translateX(-50%)' };

  return (
    <>
      <style>{css}</style>
      {shell.page === 'settings' && step === null && replaySlot && createPortal(
        <div className="card tour-replay">
          <h3>{copy.replay}</h3>
          <p>{copy.replayNote}</p>
          <Button onClick={() => { finish(false); start(); }}>{copy.replay}</Button>
        </div>,
        replaySlot,
      )}
      {current && step !== null && (
        <>
          {rect ? (
            <>
              <div className="tour-shade" style={{ left: 0, top: 0, right: 0, height: rect.top }} />
              <div className="tour-shade" style={{ left: 0, top: rect.top + rect.height, right: 0, bottom: 0 }} />
              <div className="tour-shade" style={{ left: 0, top: rect.top, width: rect.left, height: rect.height }} />
              <div className="tour-shade" style={{ left: rect.left + rect.width, top: rect.top, right: 0, height: rect.height }} />
              <div className="tour-ring" style={{ top: rect.top, left: rect.left, width: rect.width, height: rect.height }} />
            </>
          ) : <div className="tour-shade" style={{ inset: 0 }} />}
          <div className="tour-card" role="dialog" aria-modal="true" aria-label={copy.title} style={cardStyle}>
            <p className="eyebrow">{copy.step(step + 1, copy.steps.length)}</p>
            <h3>{current.title}</h3>
            <p>{current.body}</p>
            <div className="row">
              {step > 0 && <Button onClick={() => setStep(step - 1)}>{copy.back}</Button>}
              {step < copy.steps.length - 1
                ? <Button variant="primary" onClick={() => setStep(step + 1)}>{copy.next}</Button>
                : <Button variant="primary" onClick={() => finish(true)}>{copy.done}</Button>}
              <Button variant="ghost" onClick={() => finish(true)}>{copy.skip}</Button>
            </div>
          </div>
        </>
      )}
    </>
  );
}

export function TourPage() {
  return <section><p className="muted">{copy.replayNote}</p></section>;
}
