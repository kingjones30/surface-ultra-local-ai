import type { ReactNode } from 'react';
import { Button } from '../../components/Button';
import { Chip } from '../../components/Card';
import { Field, Segmented, Select, Switch, TextInput } from '../../components/Controls';
import type { RoutingState } from '../../../electron/features/routing';
import { LEAST_FREE_GB, type ReadyMode, type ReadySettings } from '../../../electron/features/routing/logic';
import { routingCopy as copy } from './copy';

/** What the user should know before saving. The guard itself is in scripts/auto_memory.py. */
export function cautions(value: ReadySettings, state: Pick<RoutingState, 'ramGB' | 'advisedGB' | 'now'>): { low: string | null; others: string[] } {
  const low = value.mode !== 'one' && state.now?.low ? copy.cautionLow : null;
  if (value.mode === 'one') return { low, others: [] };
  const others = [copy.cautionKeeps];
  if (state.ramGB <= 40) others.push(copy.cautionSmall(state.ramGB));
  else if (value.mode === 'auto' && value.most * 16 > state.ramGB) others.push(copy.cautionMany(value.most, state.ramGB));
  if (value.leaveGB !== null && value.leaveGB < state.advisedGB) others.push(copy.cautionLeave(state.advisedGB));
  if (value.mode === 'pick') others.push(copy.cautionPick);
  return { low, others };
}

export function ReadyCard({ state, value, onChange, onDashboard, children }: {
  state: RoutingState; value: ReadySettings; onChange: (next: ReadySettings) => void; onDashboard: () => void; children: ReactNode;
}) {
  const { low, others } = cautions(value, state);
  const { now } = state;
  return (
    <article className="card wide rt-stack">
      <h3>{copy.ready}</h3>
      <p style={{ margin: 0 }}>{copy.readyLead}</p>
      <div>
        <Segmented<ReadyMode> label={copy.readyMode} value={value.mode} onChange={(mode) => onChange({ ...value, mode })}
          options={[{ value: 'one', label: copy.modeOne }, { value: 'auto', label: copy.modeAuto }, { value: 'pick', label: copy.modePick }]} />
        <p className="fine muted" style={{ margin: '10px 0 0' }}>{copy.modeNote[value.mode]}</p>
      </div>
      {value.mode !== 'one' && (
        <div className="rt-grid">
          {value.mode === 'auto' && (
            <Field label={copy.most}>
              <Select value={value.most} onChange={(e) => onChange({ ...value, most: Number(e.target.value) })}>
                {[2, 3, 4, 5, 6, 7, 8].map((n) => <option key={n} value={n}>{n}</option>)}
              </Select>
            </Field>
          )}
          <Field label={copy.leave} note={copy.leaveNote}>
            <Select value={value.leaveGB === null ? 'advised' : 'own'} onChange={(e) => onChange({ ...value, leaveGB: e.target.value === 'own' ? state.advisedGB : null })}>
              <option value="advised">{copy.leaveAdvised(state.advisedGB)}</option>
              <option value="own">{copy.leaveOwn}</option>
            </Select>
          </Field>
          {value.leaveGB !== null && (
            <Field label="GB">
              <TextInput type="number" min={LEAST_FREE_GB} max={state.ramGB} step={1} value={value.leaveGB} onChange={(e) => onChange({ ...value, leaveGB: Number(e.target.value) })} />
            </Field>
          )}
        </div>
      )}
      {value.mode === 'auto' && (
        <div className="rt-line"><div><strong>{copy.preload}</strong></div>
          <Switch checked={value.preload} label={copy.preload} onChange={(preload) => onChange({ ...value, preload })} /></div>
      )}
      {value.mode === 'pick' && <div><Button size="sm" onClick={onDashboard}>{copy.openDashboard}</Button></div>}
      {low && <div className="rt-caution danger" role="alert"><p>{low}</p></div>}
      {others.length > 0 && <div className="rt-caution" role="note"><strong>{copy.caution}</strong>{others.map((text) => <p key={text}>{text}</p>)}</div>}
      {now ? (
        <div className="rt-stack" style={{ gap: 8 }}>
          <h4>{copy.loadedNow}</h4>
          {now.models.length === 0 ? <p className="fine muted" style={{ margin: 0 }}>{copy.noneLoaded}</p> : (
            <ul className="rt-list">
              {now.models.map((m) => (
                <li key={m.id}>{m.id} <span className="muted">{m.gb.toFixed(1)} GB</span> <Chip tone={m.busy ? 'ok' : 'muted'}>{m.busy ? copy.busy : copy.waiting}</Chip>{m.pinned && <> <Chip>{copy.pinned}</Chip></>}</li>
              ))}
            </ul>
          )}
          {now.freeGB !== null && <p className="fine muted" style={{ margin: 0 }}>{copy.freeNow(now.freeGB)}{now.leaveGB !== null && state.ready.mode !== 'one' ? ` · ${copy.freeLeave(now.leaveGB)}` : ''}</p>}
          {now.events.length > 0 && <p className="fine muted" style={{ margin: 0 }}>{copy.lately}: {now.events.slice(0, 2).map((e) => `${e.model} ${e.what} (${e.why})`).join(' · ')}</p>}
        </div>
      ) : value.mode !== 'one' && <p className="fine muted" style={{ margin: 0 }}>{copy.notRunning}</p>}
      {children}
    </article>
  );
}
