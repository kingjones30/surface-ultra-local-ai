import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { bridge, invoke, preview, type Recipe } from '../../bridge';
import { Button } from '../../components/Button';
import { SectionHeader } from '../../components/Card';
import { Field, Select } from '../../components/Controls';
import { Modal } from '../../components/Feedback';
import { Icon, Spinner } from '../../components/Icon';
import { fadeUp } from '../../theme/motion';
import { CHECK_ORDER, CHECK_TITLES, FIX_LABELS, type CheckId, type CheckItem, type DoctorReport, type FixId } from '../../../electron/features/doctor/reduce';
import { doctorCopy } from './copy';
import './doctor.css';

type Phase = 'wait' | 'run' | 'pass' | 'fail';

export function Doctor({ recipes }: { recipes: Recipe[] }) {
  const [report, setReport] = useState<DoctorReport | null>(null);
  const [items, setItems] = useState<Partial<Record<CheckId, CheckItem>>>({});
  const [active, setActive] = useState<CheckId | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [hashRecipe, setHashRecipe] = useState('');
  const [hashing, setHashing] = useState(false);
  const [hashProgress, setHashProgress] = useState<{ saveAs: string; seen: number; total: number } | null>(null);
  const [confirm, setConfirm] = useState<{ action: FixId; recipeIds: string[]; title: string; body: string } | null>(null);

  useEffect(() => {
    if (preview) return;
    invoke<DoctorReport | null | { ok?: boolean; error?: string }>('doctor:last').then((saved) => {
      if (!saved || !('items' in saved) || !Array.isArray(saved.items)) return;
      setReport(saved);
      setItems(Object.fromEntries(saved.items.map((item) => [item.id, item])));
    }).catch(() => undefined);
    if (!bridge) return;
    const off = bridge.on('doctor:progress', (payload) => {
      const body = payload as { phase?: string; id?: CheckId; item?: CheckItem };
      if (body.phase === 'start' && body.id) setActive(body.id);
      if (body.phase === 'done' && body.item) {
        const item = body.item;
        setItems((current) => ({ ...current, [item.id]: item }));
        setActive((current) => (current === item.id ? null : current));
      }
    });
    const offHash = bridge.on('doctor:hash-progress', (payload) => {
      const body = payload as { saveAs?: string; seen?: number; total?: number };
      if (body.saveAs && typeof body.seen === 'number' && typeof body.total === 'number') {
        setHashProgress({ saveAs: body.saveAs, seen: body.seen, total: body.total });
      }
    });
    return () => { off(); offHash(); };
  }, []);

  useEffect(() => {
    if (!hashRecipe && recipes[0]) setHashRecipe(recipes[0].id);
  }, [hashRecipe, recipes]);

  const run = async () => {
    setBusy(true);
    setNote('');
    setItems({});
    setActive(null);
    try {
      const next = await invoke<DoctorReport | { ok?: boolean; error?: string }>('doctor:run');
      if (!next || !('items' in next) || !Array.isArray(next.items)) {
        setNote(next && typeof next === 'object' && 'error' in next && typeof next.error === 'string' ? next.error : 'The check could not finish.');
        return;
      }
      setReport(next);
      setItems(Object.fromEntries(next.items.map((item) => [item.id, item])));
    } catch (err) {
      setNote(err instanceof Error ? err.message : String(err));
    } finally { setBusy(false); setActive(null); }
  };

  const fix = async (action: FixId, recipeIds: string[]) => {
    setConfirm(null);
    setBusy(true);
    setNote('');
    try {
      const result = await invoke<{ ok: boolean; detail: string }>('doctor:fix', { action, recipeIds });
      setNote(result.detail);
      // Opening Smart App Control changes nothing until the user chooses Off there, so the checks wait for them.
      if (result.ok && action !== 'smart-app-control') await run();
    } catch (err) {
      setNote(err instanceof Error ? err.message : String(err));
    } finally { setBusy(false); }
  };

  const askFix = (item: CheckItem) => {
    if (!item.fix) return;
    if (item.fix === 'redownload') {
      setConfirm({ action: item.fix, recipeIds: item.recipeIds, title: doctorCopy.confirmDownloadTitle, body: doctorCopy.confirmDownload });
      return;
    }
    if (item.fix === 'add-copilot') {
      setConfirm({ action: item.fix, recipeIds: item.recipeIds, title: doctorCopy.confirmCopilotTitle, body: doctorCopy.confirmCopilot });
      return;
    }
    void fix(item.fix, item.recipeIds);
  };

  const copy = async () => {
    const result = await invoke<{ ok: boolean; error?: string }>('doctor:copy');
    setNote(result.ok ? doctorCopy.copied : (result.error || doctorCopy.copyFail));
  };

  const hash = async () => {
    setHashing(true);
    setHashProgress(null);
    setNote('');
    try {
      const result = await invoke<{ ok: boolean; detail: string }>('doctor:hash', { recipeId: hashRecipe });
      setNote(result.detail);
      const saved = await invoke<DoctorReport | null>('doctor:last');
      if (saved) setReport(saved);
    } catch (err) {
      setNote(err instanceof Error ? err.message : String(err));
    } finally { setHashing(false); }
  };

  return (
    <section>
      <SectionHeader eyebrow={doctorCopy.eyebrow} title={doctorCopy.title} desc={doctorCopy.desc} />
      {preview && <p className="muted">{doctorCopy.preview}</p>}
      <div className="row">
        <Button variant="primary" disabled={preview || busy || hashing} loading={busy} onClick={() => { void run(); }}>{doctorCopy.run}</Button>
        <Button disabled={preview || !report} onClick={() => { void copy(); }}>{doctorCopy.copy}</Button>
      </div>
      {report && <p className="fine muted">{doctorCopy.last}: {new Date(report.at).toLocaleString()}</p>}
      {!report && !busy && <p className="muted">{preview ? doctorCopy.preview : doctorCopy.noneYet}</p>}
      <div className="doc-list">
        {CHECK_ORDER.map((id, index) => {
          const item = items[id];
          const phase: Phase = active === id ? 'run' : item ? item.status : 'wait';
          return (
            <motion.div key={id} className="doc-row" initial={fadeUp.initial} animate={fadeUp.animate} transition={{ ...fadeUp.transition, delay: index * 0.04 }}>
              <span className={`doc-dot ${phase === 'wait' ? '' : phase}`}>
                {phase === 'run' ? <Spinner size={16} /> : phase === 'pass' ? <Icon name="checkmark" size={16} /> : phase === 'fail' ? '!' : ''}
              </span>
              <div>
                <b>{CHECK_TITLES[id]}</b>
                <div className={`doc-word ${phase === 'pass' ? 'pass' : phase === 'fail' ? 'fail' : 'wait'}`}>
                  {phase === 'run' ? doctorCopy.checking : phase === 'pass' ? doctorCopy.pass : phase === 'fail' ? doctorCopy.problem : doctorCopy.waiting}
                </div>
                <small>{item?.detail ?? (preview ? doctorCopy.preview : '')}</small>
              </div>
              {item?.fix && (
                <div className="doc-actions">
                  <Button disabled={busy || hashing} onClick={() => askFix(item)}>{FIX_LABELS[item.fix]}</Button>
                </div>
              )}
            </motion.div>
          );
        })}
      </div>
      <Field label={doctorCopy.hashPick} note={doctorCopy.hashNote}>
        <Select value={hashRecipe} onChange={(event) => setHashRecipe(event.target.value)} disabled={preview || hashing || busy}>
          {recipes.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}
        </Select>
      </Field>
      <div className="row">
        <Button disabled={preview || !hashRecipe || hashing || busy} loading={hashing} onClick={() => { void hash(); }}>{doctorCopy.hash}</Button>
      </div>
      {hashProgress && hashing && (
        <div className="progress" role="progressbar" aria-valuenow={hashProgress.total ? Math.round((hashProgress.seen / hashProgress.total) * 100) : 0} aria-valuemin={0} aria-valuemax={100} aria-label={hashProgress.saveAs}>
          <span style={{ width: `${hashProgress.total ? Math.min(100, (hashProgress.seen / hashProgress.total) * 100) : 0}%` }} />
        </div>
      )}
      {note && <p className={note === doctorCopy.copied ? 'ok' : 'muted'}>{note}</p>}
      <AnimatePresence>
        {confirm && (
          <Modal key="confirm" title={confirm.title} close={() => setConfirm(null)}>
            <p>{confirm.body}</p>
            <div className="row">
              <Button variant="primary" onClick={() => { void fix(confirm.action, confirm.recipeIds); }}>{doctorCopy.confirm}</Button>
              <Button variant="ghost" onClick={() => setConfirm(null)}>{doctorCopy.cancel}</Button>
            </div>
          </Modal>
        )}
      </AnimatePresence>
    </section>
  );
}
