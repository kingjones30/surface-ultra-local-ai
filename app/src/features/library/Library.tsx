import { useCallback, useEffect, useState } from 'react';
import { bridge, invoke, preview } from '../../bridge';
import { Button } from '../../components/Button';
import { EmptyState, SectionHeader, Stat } from '../../components/Card';
import { Field, Select, TextInput } from '../../components/Controls';
import { Modal, ProgressBar } from '../../components/Feedback';
import {
  ALLOWED_PRESET_KEYS, defaultPreset, formatBytes, presetKeys, slugId,
  type DeletePlan, type LibrarySnapshot,
} from '../../../electron/features/library/logic';
import { useShell } from '../shell';
import { libraryCopy as copy } from './copy';

type ProgressEvent = { phase: string; absolutePath: string; received: number; total: number; state: string; message: string };
type RepairPlan = { recipeId: string; recipeTitle: string; remove: string[] };
type CustomRow = { id: string; title: string };

const css = `
.lib-table-wrap{overflow:auto;margin:16px 0}
.lib-table{width:100%;border-collapse:collapse}
.lib-table th,.lib-table td{text-align:left;padding:10px 8px;border-bottom:1px solid var(--line);vertical-align:top}
.lib-table th{font-size:12px;letter-spacing:.04em;text-transform:uppercase;color:var(--muted)}
.lib-path{font-size:12px;word-break:break-all}
.lib-actions{display:flex;flex-wrap:wrap;gap:6px}
`;

function when(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
}

export function Library() {
  const shell = useShell();
  const [snapshot, setSnapshot] = useState<LibrarySnapshot | null>(null);
  const [custom, setCustom] = useState<CustomRow[]>([]);
  const [error, setError] = useState('');
  const [customError, setCustomError] = useState('');
  const [progress, setProgress] = useState<ProgressEvent | null>(null);
  const [busy, setBusy] = useState('');
  const [importOpen, setImportOpen] = useState(false);
  const [notice, setNotice] = useState('');
  const [dialog, setDialog] = useState<{ title: string; body: string; confirm: string; remove: string[]; keep: { absolutePath: string; reason: string }[]; stopped: { id: string; title: string }[]; run: () => Promise<void> } | null>(null);

  const [modelPath, setModelPath] = useState('');
  const [mmprojPath, setMmprojPath] = useState('');
  const [draftPath, setDraftPath] = useState('');
  const [title, setTitle] = useState('');
  const [idTouched, setIdTouched] = useState(false);
  const [recipeId, setRecipeId] = useState('');
  const [preset, setPreset] = useState(defaultPreset());
  const [formErrors, setFormErrors] = useState<string[]>([]);

  const load = useCallback(async () => {
    if (preview) return;
    try {
      const listed = await invoke<{ ok: boolean; snapshot: LibrarySnapshot; error: string | null; customError: string | null }>('library:list');
      setSnapshot(listed.snapshot);
      setError(listed.error ?? '');
      setCustomError(listed.customError ?? '');
      const sources = await invoke<{ recipes: CustomRow[]; error: string | null }>('library:sources');
      setCustom((sources.recipes ?? []).map((recipe) => ({ id: recipe.id, title: recipe.title })));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!bridge) return undefined;
    return bridge.on('library:verify-progress', (payload) => setProgress(payload as ProgressEvent));
  }, []);

  const pick = async (setPath: (value: string) => void) => {
    const chosen = await invoke<{ ok: boolean; path?: string }>('library:pick');
    if (chosen.ok && chosen.path) setPath(chosen.path);
  };

  const save = async () => {
    setFormErrors([]);
    setBusy('import');
    try {
      const files: { role: 'model' | 'mmproj' | 'draft'; absolutePath: string }[] = [{ role: 'model', absolutePath: modelPath }];
      if (mmprojPath) files.push({ role: 'mmproj', absolutePath: mmprojPath });
      if (draftPath) files.push({ role: 'draft', absolutePath: draftPath });
      const result = await invoke<{ ok: boolean; errors?: string[] }>('library:import', { id: recipeId || slugId(title), title, files, preset });
      if (!result.ok) { setFormErrors(result.errors ?? [copy.readError]); return; }
      setNotice(copy.saved);
      setImportOpen(false);
      await load();
      await shell.refreshFiles();
    } finally { setBusy(''); }
  };

  const openFileDelete = async (absolutePath: string) => {
    const plan = await invoke<DeletePlan | { error: string }>('library:plan-delete', absolutePath);
    if ('error' in plan) { setNotice(plan.error); return; }
    setDialog({
      title: copy.deleteTitle,
      body: copy.deleteBody,
      confirm: copy.confirmDelete,
      remove: plan.remove.map((item) => item.absolutePath),
      keep: plan.keep,
      stopped: plan.recipesStopped,
      run: async () => {
        const result = await invoke<{ ok: boolean; error?: string }>('library:delete', { absolutePath, confirm: true });
        if (!result.ok) setNotice(result.error ?? copy.readError);
        setDialog(null);
        await load();
        await shell.refreshFiles();
      },
    });
  };

  const openRecipeDelete = async (id: string) => {
    const plan = await invoke<DeletePlan | { error: string }>('library:plan-delete-recipe', id);
    if ('error' in plan) { setNotice(plan.error); return; }
    setDialog({
      title: copy.deleteRecipeTitle,
      body: copy.deleteRecipeBody,
      confirm: copy.confirmDelete,
      remove: plan.remove.map((item) => item.absolutePath),
      keep: plan.keep,
      stopped: plan.recipesStopped,
      run: async () => {
        const result = await invoke<{ ok: boolean; error?: string }>('library:delete-recipe', { id, confirm: true });
        if (!result.ok) setNotice(result.error ?? copy.readError);
        setDialog(null);
        await load();
        await shell.refreshFiles();
      },
    });
  };

  const openRepair = async (absolutePath: string) => {
    const plan = await invoke<RepairPlan | { error: string }>('library:plan-repair', absolutePath);
    if ('error' in plan) { setNotice(plan.error); return; }
    setDialog({
      title: copy.repairTitle,
      body: plan.remove.length ? copy.repairBody : copy.repairNone,
      confirm: copy.confirmRepair,
      remove: plan.remove,
      keep: [],
      stopped: [{ id: plan.recipeId, title: plan.recipeTitle }],
      run: async () => {
        setDialog(null);
        setBusy('repair');
        setNotice(copy.repairRunning);
        try {
          const result = await invoke<{ ok: boolean; error?: string }>('library:repair', { absolutePath, confirm: true });
          if (!result.ok) setNotice(result.error ?? copy.readError);
          else setNotice('');
          await load();
          await shell.refreshFiles();
        } finally { setBusy(''); }
      },
    });
  };

  const verify = async (absolutePath: string) => {
    setBusy(absolutePath);
    try {
      const result = await invoke<{ ok: boolean; error?: string | null }>('library:verify', absolutePath);
      if (!result.ok && result.error) setNotice(result.error);
      else setNotice('');
      await load();
    } finally { setBusy(''); }
  };

  if (preview) {
    return (
      <section>
        <SectionHeader eyebrow={copy.eyebrow} title={copy.title} desc={copy.desc} />
        <EmptyState title={copy.previewTitle} text={copy.previewBody} />
      </section>
    );
  }

  return (
    <section>
      <style>{css}</style>
      <SectionHeader eyebrow={copy.eyebrow} title={copy.title} desc={copy.desc} />
      {error && <p className="warn">{copy.readError} {error}</p>}
      {customError && <p className="warn">{copy.customError} {customError}</p>}
      {notice && <p>{notice}</p>}
      <div className="grid">
        <Stat label={copy.total} value={formatBytes(snapshot?.totalBytes ?? null)} hint={snapshot?.modelsDir} />
        <Stat label={copy.free} value={snapshot?.freeBytes === null || snapshot?.freeBytes === undefined ? '—' : formatBytes(snapshot.freeBytes)} hint={snapshot?.freeBytes === null ? copy.freeUnknown : undefined} />
        <Stat label={copy.files} value={String(snapshot?.files.length ?? 0)} />
      </div>
      {snapshot && snapshot.outsideBytes > 0 && <p className="muted">{copy.outside(formatBytes(snapshot.outsideBytes))}</p>}
      {snapshot?.folderMissing && <p className="muted">{copy.folderMissing}</p>}
      {snapshot && snapshot.files.length === 0 && !snapshot.folderMissing && <EmptyState title={copy.emptyTitle} text={copy.emptyBody} />}
      {snapshot && snapshot.files.length > 0 && (
        <div className="lib-table-wrap card wide">
          <table className="lib-table">
            <thead><tr><th>{copy.name}</th><th>{copy.size}</th><th>{copy.usedBy}</th><th>{copy.checked}</th><th></th></tr></thead>
            <tbody>
              {snapshot.files.map((file) => {
                const live = progress && progress.absolutePath === file.absolutePath ? progress : null;
                return (
                  <tr key={file.absolutePath}>
                    <td>
                      <b>{file.name}</b>
                      <div className="lib-path muted">{file.absolutePath}</div>
                      {!file.inModelsFolder && <div className="fine muted">{copy.outsideFile}</div>}
                    </td>
                    <td>{formatBytes(file.size)}</td>
                    <td>{file.recipes.length ? file.recipes.map((recipe) => recipe.title).join(', ') : copy.unused}</td>
                    <td>{file.lastVerifiedAt ? (file.lastVerifiedOk ? copy.checkedOk(when(file.lastVerifiedAt)) : copy.checkedBad(when(file.lastVerifiedAt))) : copy.notChecked}</td>
                    <td>
                      <div className="lib-actions">
                        {file.expected && !('conflict' in file.expected) && <Button onClick={() => void verify(file.absolutePath)} loading={busy === file.absolutePath}>{copy.verify}</Button>}
                        {file.repairRecipeId && <Button onClick={() => void openRepair(file.absolutePath)}>{copy.repair}</Button>}
                        <Button variant="danger" onClick={() => void openFileDelete(file.absolutePath)}>{copy.delete}</Button>
                      </div>
                      {live && live.state === 'hashing' && <ProgressBar value={live.total ? (live.received / live.total) * 100 : 0} label={live.message} />}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <h3 className="subhead">{copy.yours}</h3>
      {custom.length === 0 ? <p className="muted">{copy.yoursEmpty}</p> : (
        <div className="grid">
          {custom.map((recipe) => (
            <article key={recipe.id} className="card">
              <h3>{recipe.title}</h3>
              <p className="fine muted">{recipe.id}</p>
              <p className="fine muted">{copy.memoryUnknown}</p>
              <Button variant="danger" onClick={() => void openRecipeDelete(recipe.id)}>{copy.deleteRecipe}</Button>
            </article>
          ))}
        </div>
      )}

      <div className="row">
        <Button variant="primary" onClick={() => setImportOpen((open) => !open)}>{importOpen ? copy.importHide : copy.importOpen}</Button>
        {busy === 'repair' && <Button onClick={() => void invoke('library:repair-stop')}>{copy.stopRepair}</Button>}
      </div>
      {importOpen && (
        <div className="card wide form">
          <h3>{copy.importTitle}</h3>
          <p>{copy.importLead}</p>
          <Field label={copy.modelFile}>
            <div className="row"><Button onClick={() => void pick(setModelPath)}>{copy.choose}</Button><span className="fine">{modelPath || copy.none}</span></div>
          </Field>
          <Field label={copy.mmprojFile}>
            <div className="row"><Button onClick={() => void pick(setMmprojPath)}>{copy.choose}</Button>{mmprojPath && <Button variant="ghost" onClick={() => setMmprojPath('')}>{copy.clear}</Button>}<span className="fine">{mmprojPath || copy.none}</span></div>
          </Field>
          <Field label={copy.draftFile}>
            <div className="row"><Button onClick={() => void pick(setDraftPath)}>{copy.choose}</Button>{draftPath && <Button variant="ghost" onClick={() => setDraftPath('')}>{copy.clear}</Button>}<span className="fine">{draftPath || copy.none}</span></div>
          </Field>
          <Field label={copy.displayName}>
            <TextInput value={title} onChange={(e) => { const next = e.target.value; setTitle(next); if (!idTouched) setRecipeId(slugId(next)); }} />
          </Field>
          <Field label={copy.recipeId} note={copy.recipeIdNote}>
            <TextInput value={recipeId} onChange={(e) => { setIdTouched(true); setRecipeId(e.target.value); }} />
          </Field>
          <h3>{copy.settings}</h3>
          {presetKeys().map((key) => {
            const rule = ALLOWED_PRESET_KEYS[key];
            const label = copy.presetLabels[key];
            if (rule.kind === 'int') {
              return (
                <Field key={key} label={label} note={`${rule.min}–${rule.max}`}>
                  <TextInput type="number" min={rule.min} max={rule.max} value={preset[key]} onChange={(e) => setPreset({ ...preset, [key]: Number(e.target.value) })} />
                </Field>
              );
            }
            return (
              <Field key={key} label={label}>
                <Select value={String(preset[key])} onChange={(e) => {
                  const raw = e.target.value;
                  const value = rule.values.some((item) => typeof item === 'number' && String(item) === raw) ? Number(raw) : raw;
                  setPreset({ ...preset, [key]: value });
                }}>
                  {rule.values.map((value) => <option key={String(value)} value={String(value)}>{String(value)}</option>)}
                </Select>
              </Field>
            );
          })}
          {formErrors.map((item) => <p key={item} className="warn">{item}</p>)}
          <Button variant="primary" loading={busy === 'import'} onClick={() => void save()}>{busy === 'import' ? copy.saving : copy.save}</Button>
        </div>
      )}

      {dialog && (
        <Modal title={dialog.title} close={() => setDialog(null)}>
          <p>{dialog.body}</p>
          <h4>{copy.willRemove}</h4>
          {dialog.remove.length ? dialog.remove.map((item) => <p key={item} className="fine lib-path">{item}</p>) : <p className="muted">{copy.nothingRemoved}</p>}
          {dialog.keep.length > 0 && <>
            <h4>{copy.willKeep}</h4>
            {dialog.keep.map((item) => <p key={item.absolutePath} className="fine">{item.absolutePath} — {item.reason}</p>)}
          </>}
          <h4>{copy.stops}</h4>
          {dialog.stopped.length ? dialog.stopped.map((item) => <p key={item.id}>{item.title}</p>) : <p className="muted">{copy.noneStop}</p>}
          <div className="row">
            <Button variant="danger" onClick={() => void dialog.run()}>{dialog.confirm}</Button>
            <Button variant="ghost" onClick={() => setDialog(null)}>{copy.cancel}</Button>
          </div>
        </Modal>
      )}
    </section>
  );
}
