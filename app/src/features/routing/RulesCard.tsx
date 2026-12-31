import { useState, type ReactNode } from 'react';
import { invoke } from '../../bridge';
import { Button } from '../../components/Button';
import { Field, Switch, Textarea, TextInput } from '../../components/Controls';
import type { RoutingState } from '../../../electron/features/routing';
import { TASK_KINDS, type OutsideRules, type OutsideSettings } from '../../../electron/features/routing/logic';
import { routingCopy as copy } from './copy';

interface Explained { ok: boolean; error?: string; where?: string; model?: string; why?: string; stays?: string | null; mostUSD?: number }

export function RulesCard({ state, value, onChange, saved, children }: {
  state: RoutingState; value: OutsideSettings; onChange: (next: OutsideSettings) => void; saved: boolean; children: ReactNode;
}) {
  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState(false);
  const [told, setTold] = useState<Explained | null>(null);
  const { rules } = value;
  const set = (next: Partial<OutsideRules>) => onChange({ ...value, rules: { ...rules, ...next } });
  const limit = (key: 'dayUSD' | 'monthUSD' | 'dayRequests' | 'maxReply', label: string, step: number, min = 0) => (
    <Field label={label}><TextInput type="number" min={min} step={step} value={rules[key]} onChange={(e) => set({ [key]: Math.max(0, Number(e.target.value) || 0) })} /></Field>
  );
  const line = (key: 'whenLocalCannot' | 'images' | 'checkSecrets' | 'noTraining', label: string, note?: string) => (
    <div className="rt-line"><div><strong>{label}</strong>{note && <span className="fine muted">{note}</span>}</div>
      <Switch checked={rules[key]} label={label} onChange={(on) => set({ [key]: on })} /></div>
  );
  const ask = async () => {
    setAsking(true);
    setTold(null);
    try { setTold(await invoke<Explained>('routing:explain', question)); } catch (e) { setTold({ ok: false, error: e instanceof Error ? e.message : String(e) }); } finally { setAsking(false); }
  };
  const { spent } = state;
  return (
    <article className="card wide rt-stack">
      <h3>{copy.rules}</h3>
      <p style={{ margin: 0 }}>{copy.rulesLead}</p>
      <Field label={copy.wish} note={copy.wishNote}>
        <Textarea rows={3} maxLength={2000} value={rules.wish} placeholder={copy.wishExample} onChange={(e) => set({ wish: e.target.value })} />
      </Field>
      <fieldset style={{ border: 0, margin: 0, padding: 0 }}>
        <legend style={{ padding: 0, marginBottom: 8, fontWeight: 500, fontSize: 13.5 }}>{copy.kinds}</legend>
        <div className="row" style={{ margin: 0, gap: 16 }}>
          {TASK_KINDS.map((kind) => (
            <label className="rt-check" key={kind}>
              <input type="checkbox" checked={rules.kinds.includes(kind)} onChange={(e) => set({ kinds: e.target.checked ? [...rules.kinds, kind] : rules.kinds.filter((k) => k !== kind) })} />
              {copy.kindNames[kind]}
            </label>
          ))}
        </div>
        <span className="fine muted" style={{ display: 'block', marginTop: 8 }}>{copy.kindsNote}</span>
      </fieldset>
      {line('whenLocalCannot', copy.whenLocalCannot, copy.whenLocalCannotNote)}
      <Field label={copy.never} note={copy.neverNote}>
        <Textarea rows={3} spellCheck={false} value={rules.never.join('\n')} onChange={(e) => set({ never: e.target.value.split('\n') })} />
      </Field>
      {line('checkSecrets', copy.secrets, copy.secretsNote)}
      {line('images', copy.images)}
      {line('noTraining', copy.training, copy.trainingNote)}
      <h4>{copy.limits}</h4>
      <div className="rt-grid">
        {limit('dayUSD', copy.day, 0.5)}{limit('monthUSD', copy.month, 1)}{limit('dayRequests', copy.requests, 10)}{limit('maxReply', copy.maxReply, 1024, 256)}
      </div>
      <p className="fine muted" style={{ margin: 0 }}>{copy.limitsNote}</p>
      {spent.problem ? <p className="fine warn" style={{ margin: 0 }}>{copy.spentProblem}</p> : (
        <p className="fine muted" style={{ margin: 0 }}>{[copy.spentToday(spent.dayUSD, state.outside.rules.dayUSD), copy.spentMonth(spent.monthUSD, state.outside.rules.monthUSD), copy.sentToday(spent.dayRequests, state.outside.rules.dayRequests)].join(' · ')}</p>
      )}
      {children}
      <div className="rt-provider">
        <h4>{copy.tryIt}</h4>
        <p className="fine muted" style={{ margin: 0 }}>{copy.tryLead}</p>
        <Textarea rows={2} aria-label={copy.tryIt} placeholder={copy.tryPlaceholder} value={question} onChange={(e) => setQuestion(e.target.value)} />
        <div className="row" style={{ margin: 0 }}>
          <Button loading={asking} disabled={!question.trim() || !saved} onClick={() => void ask()}>{copy.tryButton}</Button>
          {!saved && <span className="fine muted">{copy.tryUnsaved}</span>}
        </div>
        <div role="status">
          {told && (told.ok && told.model ? (
            <p style={{ margin: 0 }}>
              <strong>{told.where === 'outside' ? copy.tryOut(told.model) : copy.tryHere(told.model)}</strong>
              <span className="fine muted" style={{ display: 'block' }}>{[told.why, told.where === 'outside' && told.mostUSD !== undefined ? copy.tryCost(told.mostUSD) : '', told.stays ? copy.stayed(told.stays) : ''].filter(Boolean).join(' · ')}</span>
            </p>
          ) : <p className="warn" style={{ margin: 0 }}>{told.error}</p>)}
        </div>
      </div>
    </article>
  );
}
