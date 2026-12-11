import { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { invoke, type Recipe } from '../../bridge';
import { copilotCopy } from '../../copy/copilot';
import { Button } from '../../components/Button';
import { SectionHeader } from '../../components/Card';
import { Icon, Spinner } from '../../components/Icon';
import { StepArt } from '../../components/StepArt';
import type { RunFn } from '../../types';

const STEPS = copilotCopy.steps;

type StepState = 'waiting' | 'running' | 'ok' | 'fail';
interface ConnectStep { key: string; label: string; state: StepState }

function StepMark({ state }: { state: StepState }) {
  if (state === 'running') return <Spinner size={15} />;
  if (state === 'ok') return <span className="ok-icon"><Icon name="checkmark" size={15} strokeWidth={2.5} /></span>;
  if (state === 'fail') return <span className="warn"><Icon name="x" size={15} strokeWidth={2.5} /></span>;
  return <Icon name="circle" size={15} />;
}

export function Copilot({ recipes, run, onConnected }: { recipes: Recipe[]; run: RunFn; onConnected?: () => void }) {
  const [msg, setMsg] = useState('');
  const [steps, setSteps] = useState<ConnectStep[] | null>(null);
  const [copilotOpen, setCopilotOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menuOpen) return;
    const onDoc = (e: MouseEvent) => { if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenuOpen(false); };
    document.addEventListener('mousedown', onDoc); document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey); };
  }, [menuOpen]);

  const mark = (key: string, state: StepState) => setSteps((list) => (list ? list.map((s) => (s.key === key ? { ...s, state } : s)) : list));

  /** closeFirst: the user already agreed to close GitHub Copilot (it can be running in the background with no window). */
  const connect = (closeFirst = false) => run('copilot', async () => {
    setMsg('');
    setCopilotOpen(false);
    if (!recipes.length) { setSteps(null); setMsg(copilotCopy.needModel); return; }
    setSteps([
      { key: 'closed', label: closeFirst ? copilotCopy.stepClosing : copilotCopy.stepClosed, state: 'running' },
      ...recipes.map((r) => ({ key: r.id, label: copilotCopy.stepAdd(r.title), state: 'waiting' as StepState })),
    ]);
    if (closeFirst) await invoke<{ ok: boolean }>('copilot:close').catch(() => ({ ok: false }));
    const st = await invoke<{ running: boolean }>('copilot:status').catch(() => ({ running: false }));
    if (st.running) {
      mark('closed', 'fail');
      setCopilotOpen(true);
      setMsg(closeFirst ? copilotCopy.couldNotClose : copilotCopy.stillOpen);
      return;
    }
    mark('closed', 'ok');
    for (const r of recipes) {
      mark(r.id, 'running');
      const code = await invoke<number>('script:run', 'Add-Copilot-Provider.ps1', ['-Recipe', r.id]).catch(() => 1);
      if (code !== 0) { mark(r.id, 'fail'); setMsg(copilotCopy.failedOne(r.title)); return; }
      mark(r.id, 'ok');
    }
    onConnected?.();
    setMsg(copilotCopy.done);
  });

  const closeCopilot = () => run('close', async () => {
    await invoke('copilot:close');
    const st = await invoke<{ running: boolean }>('copilot:status').catch(() => ({ running: true }));
    setCopilotOpen(st.running);
    setMsg(st.running ? copilotCopy.couldNotClose : copilotCopy.closedNow);
  });

  const done = steps !== null && steps.every((s) => s.state === 'ok');
  const working = steps?.some((s) => s.state === 'running') ?? false;

  return (
    <section>
      <SectionHeader eyebrow={copilotCopy.eyebrow} title={copilotCopy.title} desc={copilotCopy.desc} />
      <div className="copilot-actions">
        <Button variant="primary" size="big" loading={working} disabled={working} onClick={() => void connect()}><Icon name="copilot" size={18} />{copilotCopy.connect}</Button>
        <div className="menu-wrap" ref={menuRef}>
          <Button onClick={() => setMenuOpen((v) => !v)} aria-haspopup="menu" aria-expanded={menuOpen}><Icon name="more" size={18} />{copilotCopy.more}</Button>
          {menuOpen && (
            <div className="menu" role="menu">
              <button role="menuitem" onClick={() => { setMenuOpen(false); void closeCopilot(); }}>{copilotCopy.closeForMe}</button>
              <button role="menuitem" onClick={() => { setMenuOpen(false); setMsg(copilotCopy.closeHint); }}>{copilotCopy.closeMyself}</button>
              <button role="menuitem" onClick={() => { setMenuOpen(false); run('open', async () => { const r = await invoke<{ ok: boolean; error?: string }>('copilot:open'); if (!r.ok) setMsg(r.error ?? ''); }); }}>{copilotCopy.open}</button>
            </div>
          )}
        </div>
      </div>
      {steps && (
        <div className="card wide" role="status" aria-live="polite">
          <h3>{done ? copilotCopy.progressDone : working ? copilotCopy.progressWorking : copilotCopy.progressStopped}</h3>
          <ul className="needs">
            {steps.map((s) => (
              <li key={s.key} className={s.state === 'ok' ? 'ok' : ''}><StepMark state={s.state} /> {s.label}</li>
            ))}
          </ul>
        </div>
      )}
      {msg && (
        <div className="card wide notice">
          <p>{msg}</p>
          {copilotOpen && (
            <div className="row">
              <Button variant="primary" disabled={working} onClick={() => void connect(true)}>{copilotCopy.closeAndConnect}</Button>
              <Button disabled={working} onClick={() => void connect()}>{copilotCopy.tryAgain}</Button>
            </div>
          )}
          {done && (
            <div className="row">
              <Button variant="primary" onClick={() => run('open', async () => { const r = await invoke<{ ok: boolean; error?: string }>('copilot:open'); if (!r.ok) setMsg(r.error ?? ''); })}><Icon name="copilot" size={16} />{copilotCopy.open}</Button>
            </div>
          )}
        </div>
      )}
      <h3 className="subhead">{copilotCopy.pick}</h3>
      <div className="grid steps-grid">
        {STEPS.map((s, i) => (
          <motion.article key={s} className="card step hoverable" initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.12 }}>
            <StepArt index={i} /><span className="step-badge">{i + 1}</span><p>{s}</p>
          </motion.article>
        ))}
      </div>
    </section>
  );
}
