import { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { invoke, type Recipe } from '../bridge';
import { Button } from '../components/Button';
import { SectionHeader } from '../components/Card';
import { Icon } from '../components/Icon';
import { StepArt } from '../components/StepArt';
import type { RunFn } from '../types';

const STEPS = [
  'Open the GitHub Copilot app.',
  'Open the model picker at the top of a new chat.',
  'Pick your local model by name — it loads in about half a minute the first time.',
];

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
    if (!recipes.length) { setMsg('Download a model first, then come back here.'); return; }
    const st = await invoke<{ running: boolean }>('copilot:status');
    if (st.running) { setMsg('GitHub Copilot is open. It must be closed first — use “Close Copilot for me” (it asks the app to close politely) or close it yourself, then press Connect again.'); return; }
    for (const r of recipes) {
      const code = await invoke<number>('script:run', 'Add-Copilot-Provider.ps1', ['-Recipe', r.id]);
      if (code !== 0) { setMsg('Connecting did not finish — see Logs, then try again.'); return; }
    }
    onConnected?.();
    setMsg('Done. Open Copilot and pick your model (see the three steps below).');
  });

  return (
    <section>
      <SectionHeader title="Connect to Copilot" desc="Adds every downloaded model to the GitHub Copilot app. Copilot must be closed while this runs; its database is backed up first." />
      {msg && <div className="card wide notice"><p>{msg}</p></div>}
      <div className="copilot-actions">
        <Button variant="primary" size="big" onClick={connect}><Icon name="copilot" size={18} />Connect my models</Button>
        <div className="menu-wrap" ref={menuRef}>
          <Button onClick={() => setMenuOpen((v) => !v)} aria-haspopup="menu" aria-expanded={menuOpen}><Icon name="more" size={18} />More actions</Button>
          {menuOpen && (
            <div className="menu" role="menu">
              <button role="menuitem" onClick={() => { setMenuOpen(false); run('close', () => invoke('copilot:close')); }}>Close Copilot for me</button>
              <button role="menuitem" onClick={() => { setMenuOpen(false); setMsg('Close Copilot yourself, then press “Connect my models” again.'); }}>I&apos;ll close it myself</button>
              <button role="menuitem" onClick={() => { setMenuOpen(false); run('open', async () => { const r = await invoke<any>('copilot:open'); if (!r.ok) setMsg(r.error); }); }}>Open Copilot</button>
            </div>
          )}
        </div>
      </div>
      <h3 className="subhead">Pick your model in Copilot</h3>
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
