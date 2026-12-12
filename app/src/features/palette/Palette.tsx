import { useEffect, useMemo, useRef, useState } from 'react';
import { invoke, preview } from '../../bridge';
import { features } from '../registry';
import { useShell } from '../shell';
import { replayTour } from '../tour/bus';
import { buildPaletteItems, rankPalette, type PaletteItem } from '../../../electron/features/palette/rank';
import { paletteCopy as copy } from './copy';

const css = `
.pal-root{position:fixed;inset:0;z-index:80;display:grid;align-items:start;justify-items:center;padding:12vh 16px 16px}
.pal-back{position:absolute;inset:0;background:rgba(7,9,20,.55);border:0}
.pal-panel{position:relative;width:min(560px,94vw);background:var(--drawer-bg);border:1px solid var(--line);border-radius:16px;box-shadow:var(--shadow);overflow:hidden}
.pal-panel input{width:100%;border:0;border-bottom:1px solid var(--line);background:transparent;color:var(--text);padding:16px 18px;font:inherit;font-size:16px}
.pal-list{max-height:360px;overflow:auto;margin:0;padding:6px;list-style:none}
.pal-list button{width:100%;text-align:left;background:transparent;border:0;border-radius:10px;padding:10px 12px;display:flex;justify-content:space-between;gap:12px}
.pal-list button.on,.pal-list button:hover{background:var(--panel2)}
.pal-kind{font-size:12px;color:var(--muted)}
`;

export function PaletteOverlay() {
  const shell = useShell();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [note, setNote] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  const items = useMemo(() => buildPaletteItems(
    features.map((feature) => ({ id: feature.id, title: feature.title, group: feature.group, nav: feature.nav })),
    [
      { id: 'start-router', title: copy.actions.startRouter, hint: copy.actionHints.startRouter },
      { id: 'stop-router', title: copy.actions.stopRouter, hint: copy.actionHints.stopRouter },
      { id: 'start-services', title: copy.actions.startServices, hint: copy.actionHints.startServices },
      { id: 'open-copilot', title: copy.actions.openCopilot, hint: copy.actionHints.openCopilot },
      { id: 'doctor', title: copy.actions.doctor, hint: copy.actionHints.doctor },
      { id: 'new-chat', title: copy.actions.newChat, hint: copy.actionHints.newChat },
      { id: 'replay-tour', title: copy.actions.replay, hint: copy.actionHints.replay },
    ],
  ), []);
  const results = rankPalette(query, items);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setOpen(true);
        setQuery('');
        setActive(0);
        setNote('');
      } else if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => { if (open) inputRef.current?.focus(); }, [open]);
  useEffect(() => { setActive(0); }, [query]);

  const run = (item: PaletteItem) => {
    setOpen(false);
    if (item.kind === 'feature') { shell.go(item.id as Parameters<typeof shell.go>[0]); return; }
    if (item.id === 'doctor') { shell.go('check'); return; }
    if (item.id === 'new-chat') { shell.go('home'); return; }
    if (item.id === 'replay-tour') { replayTour(); return; }
    if (preview) { setOpen(true); setNote(copy.preview); return; }
    const job = item.id === 'start-router'
      ? () => invoke('script:run', 'Start-Local-Models.ps1', [])
      : item.id === 'stop-router'
        ? () => invoke('script:run', 'Stop-Local-Models.ps1', [])
        : item.id === 'start-services'
          ? () => invoke('script:run', 'Start-AI-Services.ps1', [])
          : () => invoke('copilot:open');
    void shell.run(item.id, job);
  };

  if (!open) return null;
  return (
    <div className="pal-root">
      <style>{css}</style>
      <button className="pal-back" aria-label={copy.title} onClick={() => setOpen(false)} />
      <div className="pal-panel" role="dialog" aria-modal="true" aria-label={copy.title}>
        <input
          ref={inputRef}
          value={query}
          placeholder={copy.placeholder}
          aria-label={copy.placeholder}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown') { event.preventDefault(); setActive((n) => Math.min(results.length - 1, n + 1)); }
            if (event.key === 'ArrowUp') { event.preventDefault(); setActive((n) => Math.max(0, n - 1)); }
            if (event.key === 'Enter' && results[active]) run(results[active]);
          }}
        />
        {note && <p className="fine" style={{ padding: '8px 16px' }}>{note}</p>}
        <ul className="pal-list" role="listbox">
          {results.length === 0 && <li className="muted" style={{ padding: 12 }}>{copy.empty}</li>}
          {results.map((item, index) => (
            <li key={`${item.kind}:${item.id}`}>
              <button type="button" role="option" aria-selected={index === active} className={index === active ? 'on' : ''} onMouseEnter={() => setActive(index)} onClick={() => run(item)}>
                <span>{item.title}</span>
                <span className="pal-kind">{item.hint}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

export function PalettePage() {
  return <section><p className="muted">{copy.hint}</p></section>;
}
