import { useState, type ReactNode } from 'react';
import { invoke } from '../../bridge';
import { Button } from '../../components/Button';
import { Chip } from '../../components/Card';
import { Field, Select, Switch, TextInput } from '../../components/Controls';
import type { RoutingState } from '../../../electron/features/routing';
import { KNOWN_PROVIDERS, PROVIDER_ID, addressProblem, isHome, isLocal, type OutsideModel, type OutsideProvider, type OutsideSettings } from '../../../electron/features/routing/logic';
import { routingCopy as copy } from './copy';

const hostOf = (base: string) => { try { return new URL(base).hostname; } catch { return ''; } };
const originOf = (base: string) => { try { const u = new URL(base); return `${u.protocol}//${u.hostname}:${u.port || (u.protocol === 'https:' ? 443 : 80)}`; } catch { return ''; } };

export function OutsideCard({ state, value, onChange, onKeys, onCopilot, children }: {
  state: RoutingState; value: OutsideSettings; onChange: (next: OutsideSettings) => void; onKeys: () => Promise<void>; onCopilot: () => void; children?: ReactNode;
}) {
  const [pick, setPick] = useState('');
  const [own, setOwn] = useState({ id: '', base: '' });
  const names = Object.keys(value.providers);
  const set = (id: string, next: OutsideProvider) => onChange({ ...value, providers: { ...value.providers, [id]: next } });
  const known = KNOWN_PROVIDERS.find((k) => k.id === pick);
  const newId = pick === 'other' ? own.id : pick;
  const canAdd = pick === 'other' ? PROVIDER_ID.test(own.id) && !names.includes(own.id) && !KNOWN_PROVIDERS.some((k) => k.id === own.id) && own.base !== '' : !!known;
  const add = () => {
    set(newId, { base: known?.base ?? own.base.trim(), allowPlain: false, onThisPC: false, models: [] });
    setPick('');
    setOwn({ id: '', base: '' });
  };
  return (
    <article className="card wide rt-stack">
      <div className="rt-head">
        <h3>{copy.outside}</h3>
        <Switch checked={value.on} label={copy.outsideSwitch} onChange={(on) => onChange({ ...value, on })} />
      </div>
      <p style={{ margin: 0 }}>{copy.outsideLead}</p>
      {state.outsideBroken && <div className="rt-caution stop" role="alert"><p>{copy.outsideBroken}</p></div>}
      <div className="rt-caution stop" role="note"><strong>{copy.outsideWarnTitle}</strong><p>{copy.outsideWarn}</p></div>
      {value.on && !state.autoOn && (
        <div className="rt-caution" role="note"><p>{copy.autoOff}</p><p><Button size="sm" onClick={onCopilot}>{copy.openCopilot}</Button></p></div>
      )}
      {names.map((id) => (
        <Provider key={id} id={id} value={value.providers[id]} savedFor={state.keys[id] ?? null} onChange={(next) => set(id, next)} onKeys={onKeys}
          onRemove={() => onChange({ ...value, providers: Object.fromEntries(Object.entries(value.providers).filter(([name]) => name !== id)) })} />
      ))}
      <div className="rt-grid" style={{ alignItems: 'end' }}>
        <Field label={copy.addProvider}>
          <Select value={pick} onChange={(e) => setPick(e.target.value)}>
            <option value="">{copy.pickProvider}</option>
            {KNOWN_PROVIDERS.filter((k) => !names.includes(k.id)).map((k) => <option key={k.id} value={k.id}>{k.title}</option>)}
            <option value="other">{copy.otherProvider}</option>
          </Select>
        </Field>
        {pick === 'other' && <Field label={copy.otherName} note={copy.otherNameNote}><TextInput value={own.id} onChange={(e) => setOwn({ ...own, id: e.target.value })} /></Field>}
        {pick === 'other' && <Field label={copy.address} note={copy.addressNote}><TextInput value={own.base} spellCheck={false} onChange={(e) => setOwn({ ...own, base: e.target.value })} /></Field>}
        <div><Button disabled={!canAdd} onClick={add}>{copy.add}</Button></div>
      </div>
      {children}
    </article>
  );
}

function Provider({ id, value, savedFor, onChange, onRemove, onKeys }: {
  id: string; value: OutsideProvider; savedFor: string | null; onChange: (next: OutsideProvider) => void; onRemove: () => void; onKeys: () => Promise<void>;
}) {
  const known = KNOWN_PROVIDERS.find((k) => k.id === id);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [list, setList] = useState<OutsideModel[] | null>(null);
  const [find, setFind] = useState('');
  const [name, setName] = useState('');
  const problem = addressProblem(value.base, value.allowPlain);
  const host = hostOf(value.base);
  const hasKey = savedFor !== null && savedFor === originOf(value.base);

  const run = async (what: string, call: () => Promise<{ ok: boolean; error?: string }>, done: string) => {
    setBusy(what);
    setNote(null);
    try {
      const got = await call();
      setNote({ ok: got.ok, text: got.ok ? done : got.error ?? '' });
      if (got.ok) await onKeys();
    } catch (e) { setNote({ ok: false, text: e instanceof Error ? e.message : String(e) }); } finally { setBusy(''); }
  };
  const saveKey = () => { const typed = key; setKey(''); void run('key', () => invoke('routing:key-set', id, value.base, value.allowPlain, typed), copy.keyDone); };
  const getList = () => run('list', async () => {
    const got = await invoke<{ ok: boolean; error?: string; models?: OutsideModel[] }>('routing:models', id, value.base, value.allowPlain);
    if (got.ok) setList(got.models ?? []);
    return got;
  }, '');
  const put = (model: OutsideModel) => { if (!value.models.some((m) => m.id === model.id)) onChange({ ...value, models: [...value.models, model] }); };
  const change = (model: OutsideModel) => onChange({ ...value, models: value.models.map((m) => (m.id === model.id ? model : m)) });
  const price = (text: string) => (text.trim() === '' || !Number.isFinite(Number(text)) ? null : Math.max(0, Number(text)));
  const free = value.onThisPC || (id === 'ollama' && isLocal(host));
  const shown = (list ?? []).filter((m) => m.id.toLowerCase().includes(find.trim().toLowerCase()) && !value.models.some((v) => v.id === m.id));

  return (
    <div className="rt-provider">
      <div className="rt-head">
        <h4 style={{ flex: 1 }}>{known?.title ?? id} <span className="fine muted">{value.base}</span></h4>
        {(known?.key ?? true) && <Chip tone={hasKey ? 'ok' : 'warn'}>{hasKey ? copy.keySaved : savedFor ? copy.keyOther : copy.keyNone}</Chip>}
        <Button size="sm" variant="ghost" onClick={onRemove}>{copy.removeProvider}</Button>
      </div>
      {problem && <p className="fine warn" style={{ margin: 0 }}>{problem}</p>}
      {!known && value.base.startsWith('http:') && isHome(host) && (
        <div className="rt-line"><div><strong>{copy.allowPlain}</strong><span className="fine muted">{copy.allowPlainNote}</span></div>
          <Switch checked={value.allowPlain} label={copy.allowPlain} onChange={(allowPlain) => onChange({ ...value, allowPlain })} /></div>
      )}
      {!known && isLocal(host) && (
        <div className="rt-line"><div><strong>{copy.onThisPC}</strong><span className="fine muted">{copy.onThisPCNote}</span></div>
          <Switch checked={value.onThisPC} label={copy.onThisPC} onChange={(onThisPC) => onChange({ ...value, onThisPC })} /></div>
      )}
      {(known?.key ?? true) ? (
        <form className="rt-stack" style={{ gap: 8 }} onSubmit={(e) => { e.preventDefault(); if (key.trim()) saveKey(); }}>
          <div className="row" style={{ margin: 0 }}>
            <TextInput type="password" autoComplete="off" spellCheck={false} aria-label={`${known?.title ?? id}: ${copy.key}`} placeholder={copy.keyPaste} value={key}
              style={{ flex: 1, minWidth: 200 }} onChange={(e) => setKey(e.target.value)} />
            <Button type="submit" loading={busy === 'key'} disabled={!key.trim() || !!problem}>{savedFor ? copy.keyReplace : copy.keySave}</Button>
            {savedFor && <Button variant="danger" loading={busy === 'delete'} onClick={() => void run('delete', () => invoke('routing:key-delete', id), copy.keyGone)}>{copy.keyDelete}</Button>}
          </div>
          <span className="fine muted">{copy.keyNote}{known?.keyPage && ` ${copy.keyWhere(known.keyPage)}.`}</span>
        </form>
      ) : <span className="fine muted">{copy.keyNotNeeded}</span>}
      {note && note.text && <p role="status" className={`fine ${note.ok ? 'ok' : 'warn'}`} style={{ margin: 0 }}>{note.text}</p>}

      <strong>{copy.models}</strong>
      {value.models.length === 0 && <p className="fine muted" style={{ margin: 0 }}>{copy.modelsNone}</p>}
      {value.models.map((m) => (
        <div className="rt-model" key={m.id}>
          <div style={{ overflowWrap: 'anywhere', alignSelf: 'center' }}>{m.id} {!free && (m.in === null || m.out === null) && <Chip tone="warn">{copy.priceMissing}</Chip>}</div>
          <Field label={copy.priceIn}><TextInput type="number" min={0} step="any" value={m.in ?? ''} onChange={(e) => change({ ...m, in: price(e.target.value) })} /></Field>
          <Field label={copy.priceOut}><TextInput type="number" min={0} step="any" value={m.out ?? ''} onChange={(e) => change({ ...m, out: price(e.target.value) })} /></Field>
          <Button size="sm" variant="ghost" aria-label={`${copy.remove} ${m.id}`} onClick={() => onChange({ ...value, models: value.models.filter((v) => v.id !== m.id) })}>{copy.remove}</Button>
        </div>
      ))}
      {value.models.length > 0 && !free && <span className="fine muted">{copy.priceNote}</span>}
      <div className="row" style={{ margin: 0 }}>
        <Button size="sm" loading={busy === 'list'} disabled={!!problem} onClick={() => void getList()}>{busy === 'list' ? copy.gettingList : copy.getList}</Button>
        <TextInput aria-label={copy.byName} placeholder={copy.byName} value={name} spellCheck={false} style={{ flex: 1, minWidth: 180 }} onChange={(e) => setName(e.target.value)} />
        <Button size="sm" disabled={!name.trim()} onClick={() => { put(list?.find((m) => m.id === name.trim()) ?? { id: name.trim(), context: 0, vision: false, in: null, out: null }); setName(''); }}>{copy.add}</Button>
      </div>
      {list && (
        <div className="rt-stack" style={{ gap: 8 }}>
          <div className="row" style={{ margin: 0 }}>
            <TextInput aria-label={copy.find} placeholder={copy.find} value={find} style={{ flex: 1 }} onChange={(e) => setFind(e.target.value)} />
            <span className="fine muted">{copy.found(Math.min(shown.length, 100), list.length)}</span>
          </div>
          <div className="rt-pick">
            {shown.slice(0, 100).map((m) => (
              <button type="button" key={m.id} onClick={() => put(m)}><span>{m.id}</span><span className="muted">{m.in === null || m.out === null ? '' : `$${m.in} / $${m.out}`}</span></button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
