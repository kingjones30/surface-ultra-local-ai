import { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { invoke, type Recipe } from '../../bridge';
import { copilotCopy } from '../../copy/copilot';
import { Button } from '../../components/Button';
import { SectionHeader } from '../../components/Card';
import { Icon } from '../../components/Icon';
import { StepArt } from '../../components/StepArt';
import type { RunFn } from '../../types';

const STEPS = copilotCopy.steps;

export function Copilot({ recipes, run, onConnected }: { recipes: Recipe[]; run: RunFn; onConnected?: () => void }) {
  const [msg, setMsg] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menuOpen) return;
    const onDoc = (e: MouseEvent) => { if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenuOpen(false); };
    document.addEventListener('mousedown', onDoc); document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey); };
  }, [menuOpen]);

  const connect = () => run('copilot', async () => {
    if (!recipes.length) { setMsg(copilotCopy.needModel); return; }
    const st = await invoke<{ running: boolean }>('copilot:status');
    if (st.running) { setMsg(copilotCopy.stillOpen); return; }
    for (const r of recipes) {
      const code = await invoke<number>('script:run', 'Add-Copilot-Provider.ps1', ['-Recipe', r.id]);
      if (code !== 0) { setMsg(copilotCopy.failed); return; }
    }
    onConnected?.();
    setMsg(copilotCopy.done);
  });

  return (
    <section>
      <SectionHeader eyebrow={copilotCopy.eyebrow} title={copilotCopy.title} desc={copilotCopy.desc} />
      {msg && <div className="card wide notice"><p>{msg}</p></div>}
      <div className="copilot-actions">
        <Button variant="primary" size="big" onClick={connect}><Icon name="copilot" size={18} />{copilotCopy.connect}</Button>
        <div className="menu-wrap" ref={menuRef}>
          <Button onClick={() => setMenuOpen((v) => !v)} aria-haspopup="menu" aria-expanded={menuOpen}><Icon name="more" size={18} />{copilotCopy.more}</Button>
          {menuOpen && (
            <div className="menu" role="menu">
              <button role="menuitem" onClick={() => { setMenuOpen(false); run('close', () => invoke('copilot:close')); }}>{copilotCopy.closeForMe}</button>
              <button role="menuitem" onClick={() => { setMenuOpen(false); setMsg(copilotCopy.closeHint); }}>{copilotCopy.closeMyself}</button>
              <button role="menuitem" onClick={() => { setMenuOpen(false); run('open', async () => { const r = await invoke<any>('copilot:open'); if (!r.ok) setMsg(r.error); }); }}>{copilotCopy.open}</button>
            </div>
          )}
        </div>
      </div>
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
