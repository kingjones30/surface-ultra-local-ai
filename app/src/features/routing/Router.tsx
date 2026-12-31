import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke, preview } from '../../bridge';
import { Button } from '../../components/Button';
import { Chip, EmptyState, SectionHeader } from '../../components/Card';
import { Skeleton } from '../../components/Feedback';
import { useShell } from '../shell';
import type { RoutingLive, RoutingState } from '../../../electron/features/routing';
import type { OutsideSettings, ReadySettings } from '../../../electron/features/routing/logic';
import { OutsideCard } from './OutsideCard';
import { ReadyCard } from './ReadyCard';
import { RulesCard } from './RulesCard';
import { routingCopy as copy } from './copy';

type Answer = { ok: boolean; error?: string };

const css = `
.rt{display:grid;gap:20px;margin-top:20px}
.rt{grid-template-columns:minmax(0,1fr)}.rt>.card{margin:0;min-width:0}.rt-stack,.rt-provider{grid-template-columns:minmax(0,1fr)}
.rt h3{margin:0}.rt h4{margin:0;font-size:14px;text-transform:none;letter-spacing:0;color:var(--text)}
.rt-head{display:flex;align-items:center;gap:12px;flex-wrap:wrap}.rt-head h3{flex:1}
.rt-stack{display:grid;gap:16px}
.rt-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:16px;align-items:start}
.rt-line{display:flex;align-items:center;gap:12px}.rt-line>div{flex:1;min-width:0}.rt-line strong{font-weight:500}
.rt-line .fine{display:block}
.rt-list{list-style:none;margin:0;padding:0;display:grid;gap:8px}
.rt-list li{overflow-wrap:anywhere}
.rt-caution{border-radius:var(--radius-sm);padding:12px 14px;background:var(--warn-soft);color:var(--text);font-size:13.5px}
.rt-caution strong{color:var(--warn);display:block;margin-bottom:4px}
.rt-caution p{margin:0}.rt-caution p+p{margin-top:6px}
.rt-caution.stop{background:var(--danger-soft)}.rt-caution.stop strong{color:var(--danger)}
.rt-model{display:grid;grid-template-columns:minmax(0,1fr) 110px 110px auto;gap:10px;align-items:end}
.rt-provider{border-top:1px solid var(--border);padding-top:16px;display:grid;gap:14px}
.rt-pick{max-height:220px;overflow:auto;border:1px solid var(--border);border-radius:var(--radius-sm);padding:6px}
.rt-pick button{display:flex;width:100%;gap:8px;justify-content:space-between;text-align:left;background:transparent;border:0;color:var(--text);padding:6px 8px;border-radius:6px;font:inherit;font-size:13px;cursor:pointer;overflow-wrap:anywhere}
.rt-pick button:hover,.rt-pick button:focus-visible{background:var(--surface-3)}
.rt-check{display:flex;gap:8px;align-items:center;font-size:13.5px;color:var(--text)}
.rt-check input{width:auto;margin:0}
@media(max-width:760px){.rt-model{grid-template-columns:1fr 1fr}.rt-model>:first-child{grid-column:1/-1}}
`;

export function SaveRow({ dirty, saving, note, onSave, onUndo }: { dirty: boolean; saving: boolean; note: Answer | null; onSave: () => void; onUndo: () => void }) {
  return (
    <div className="row" style={{ margin: 0 }}>
      <Button variant="primary" loading={saving} disabled={!dirty} onClick={onSave}>{saving ? copy.saving : copy.save}</Button>
      {dirty && !saving && <Button variant="ghost" onClick={onUndo}>{copy.undo}</Button>}
      <span role="status" className={`fine ${note && !note.ok ? 'warn' : 'muted'}`}>{dirty && (!note || note.ok) ? copy.unsaved : note ? (note.ok ? copy.saved : note.error) : ''}</span>
    </div>
  );
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function Router() {
  const shell = useShell();
  const [state, setState] = useState<RoutingState | null>(null);
  const [error, setError] = useState('');
  const [ready, setReady] = useState<ReadySettings | null>(null);
  const [outside, setOutside] = useState<OutsideSettings | null>(null);
  const [saving, setSaving] = useState<'' | 'ready' | 'outside'>('');
  const [note, setNote] = useState<{ ready: Answer | null; outside: Answer | null }>({ ready: null, outside: null });
  const drafts = useRef({ ready, outside, state });
  drafts.current = { ready, outside, state };

  /** Reads everything again. What the user has typed and not saved stays. */
  const load = useCallback(async () => {
    try {
      const next = await invoke<RoutingState>('routing:get');
      const { ready: r, outside: o, state: before } = drafts.current;
      if (!r || !before || same(r, before.ready)) setReady(next.ready);
      if (!o || !before || same(o, before.outside)) setOutside(next.outside);
      setState(next);
      setError('');
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }, []);

  useEffect(() => {
    if (preview) return undefined;
    void load();
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      invoke<RoutingLive>('routing:live').then((now) => setState((s) => (s ? { ...s, ...now } : s))).catch(() => undefined);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [load]);

  const save = async (what: 'ready' | 'outside', data: ReadySettings | OutsideSettings) => {
    setSaving(what);
    setNote((n) => ({ ...n, [what]: null }));
    let answer: Answer;
    try { answer = await invoke<Answer>(`routing:save-${what}`, data); } catch (e) { answer = { ok: false, error: e instanceof Error ? e.message : String(e) }; }
    if (answer.ok) {
      // The saved form can differ (spaces cut, empty lines gone), so take it from the file.
      drafts.current = { ...drafts.current, [what]: null };
    }
    await load();
    setNote((n) => ({ ...n, [what]: answer }));
    setSaving('');
  };

  if (preview) {
    return (
      <section>
        <SectionHeader eyebrow={copy.eyebrow} title={copy.title} desc={copy.desc} />
        <EmptyState title={copy.previewTitle} text={copy.previewBody} />
      </section>
    );
  }
  // One set of settings on two cards, so the button is on both.
  const saveOutside = state && outside && (
    <SaveRow dirty={!same(outside, state.outside) || state.outsideBroken} saving={saving === 'outside'} note={note.outside} onSave={() => void save('outside', outside)} onUndo={() => setOutside(state.outside)} />
  );
  return (
    <section>
      <style>{css}</style>
      <SectionHeader eyebrow={copy.eyebrow} title={copy.title} desc={copy.desc} />
      {error && <p className="warn" role="alert">{error}</p>}
      {!state || !ready || !outside ? !error && <Skeleton height={160} /> : (
        <div className="rt">
          <ReadyCard state={state} value={ready} onChange={setReady} onDashboard={() => shell.go('dashboard')}>
            <SaveRow dirty={!same(ready, state.ready)} saving={saving === 'ready'} note={note.ready} onSave={() => void save('ready', ready)} onUndo={() => setReady(state.ready)} />
          </ReadyCard>
          <OutsideCard state={state} value={outside} onChange={setOutside} onKeys={load} onCopilot={() => shell.go('copilot-center')}>{saveOutside}</OutsideCard>
          <RulesCard state={state} value={outside} onChange={setOutside} saved={same(outside, state.outside)}>
            {saveOutside}
          </RulesCard>
          <Latest state={state} />
        </div>
      )}
    </section>
  );
}

export function Latest({ state }: { state: RoutingState }) {
  return (
    <article className="card wide rt-stack">
      <h3>{copy.latest}</h3>
      {state.decisions.length === 0 ? <p className="fine muted" style={{ margin: 0 }}>{copy.latestNone}</p> : (
        <ul className="rt-list">
          {state.decisions.map((row, i) => (
            <li key={`${row.at}-${i}`}>
              {row.model} <Chip tone={row.outside ? 'warn' : 'ok'}>{row.outside ? copy.out : copy.here}</Chip>
              <span className="fine muted" style={{ display: 'block' }}>
                {[new Date(row.at).toLocaleTimeString(), row.reason, row.usd === undefined ? '' : copy.cost(row.usd),
                  row.cached && row.tokens ? copy.cached(row.cached, row.tokens) : '', row.stays ? copy.stayed(row.stays) : ''].filter(Boolean).join(' · ')}
              </span>
            </li>
          ))}
        </ul>
      )}
    </article>
  );
}
