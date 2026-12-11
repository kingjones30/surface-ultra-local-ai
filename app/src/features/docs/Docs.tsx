import { useCallback, useEffect, useState } from 'react';
import { bridge, invoke, preview, type Recipe, type Settings } from '../../bridge';
import { Button } from '../../components/Button';
import { Card, EmptyState, SectionHeader } from '../../components/Card';
import { Field, TextInput, Textarea } from '../../components/Controls';
import { Modal, ProgressBar } from '../../components/Feedback';
import { Icon } from '../../components/Icon';
import { SafeText } from '../../components/SafeText';
import { MAX_DOCUMENT_BYTES } from '../../../electron/features/docs/logic/limits';
import { parseCitations } from '../../../electron/features/docs/logic/citations';
import { buildDocsMessages, passageWhere } from '../../../electron/features/docs/logic/prompt';
import type { Passage } from '../../../electron/features/docs/logic/types';
import { pickChatModel } from '../voice/chatModel';
import { timingPhrases } from '../voice/copy';
import { streamChat } from '../voice/streamChat';
import type { RouterTimings } from '../voice/sse';
import type { Page, RunFn } from '../../types';
import { docsCopy } from './copy';
import './docs.css';

interface StoredFile {
  id: string;
  name: string;
  path: string;
  status: 'ready' | 'error';
  error: string | null;
  pages: number | null;
  chunks: number;
  seconds: number;
  updatedAt: string;
}
interface CollectionSummary {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  dim: number | null;
  chunks: number;
  files: StoredFile[];
}
interface DocProgress {
  collectionId: string;
  fileName: string;
  phase: 'reading' | 'embedding' | 'done' | 'error';
  pages: number | null;
  chunks: number;
  embedded: number;
  seconds: number;
  error?: string;
}
interface AskTurn {
  id: string;
  question: string;
  answer: string;
  passages: Passage[];
  timings: RouterTimings | null;
  error: string;
  done: boolean;
  note: string;
}

const ACCEPT = /\.(pdf|docx|md|markdown|txt|html|htm)$/i;

function progressLine(progress: DocProgress): string {
  if (progress.phase === 'reading') return docsCopy.reading(progress.fileName);
  if (progress.phase === 'embedding') return docsCopy.embedding(progress.fileName, progress.embedded, progress.chunks, progress.seconds);
  if (progress.phase === 'done') return docsCopy.indexed(progress.fileName, progress.pages, progress.chunks, progress.seconds);
  return docsCopy.failed(progress.fileName, progress.error || '');
}

export function Docs({ run, settings, downloaded, go }: {
  run: RunFn;
  settings: Settings;
  downloaded: Recipe[];
  go: (page: Page) => void;
}) {
  const [root, setRoot] = useState('');
  const [collections, setCollections] = useState<CollectionSummary[]>([]);
  const [selected, setSelected] = useState('');
  const [name, setName] = useState('');
  const [rename, setRename] = useState('');
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [banner, setBanner] = useState('');
  const [progress, setProgress] = useState<DocProgress | null>(null);
  const [hot, setHot] = useState(false);
  const [busyId, setBusyId] = useState('');
  const [health, setHealth] = useState<{ running: boolean; error?: string } | null>(null);
  const [router, setRouter] = useState<{ running: boolean; loaded?: string[] } | null>(null);
  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState(false);
  const [turns, setTurns] = useState<AskTurn[]>([]);

  const refreshLists = useCallback(async () => {
    if (preview) return;
    try {
      const [info, listed] = await Promise.all([
        invoke<{ root: string }>('docs:info'),
        invoke<{ collections: CollectionSummary[] }>('docs:list'),
      ]);
      setRoot(info.root);
      setCollections(listed.collections);
      setSelected((current) => current && listed.collections.some((item) => item.id === current) ? current : (listed.collections[0]?.id ?? ''));
    } catch (e) { setBanner(e instanceof Error ? e.message : String(e)); }
  }, []);

  const refreshServices = useCallback(() => {
    if (preview) return;
    invoke<{ running: boolean; error?: string }>('services:health').then(setHealth).catch((e) => setHealth({ running: false, error: String(e) }));
    invoke<{ running: boolean; loaded?: string[] }>('router:status').then(setRouter).catch(() => setRouter({ running: false, loaded: [] }));
  }, []);

  useEffect(() => {
    void refreshLists();
    refreshServices();
    if (preview || !bridge) return;
    const timer = setInterval(refreshServices, 8000);
    const off = bridge.on('docs:progress', (payload) => setProgress(payload as DocProgress));
    return () => { clearInterval(timer); off(); };
  }, [refreshLists, refreshServices]);

  const current = collections.find((item) => item.id === selected) ?? null;
  useEffect(() => { setRename(current?.name ?? ''); }, [current?.id, current?.name]);

  const servicesUp = health?.running === true;
  const routerUp = router?.running === true;
  const modelId = pickChatModel(downloaded.map((recipe) => recipe.id), router?.loaded ?? []);

  const create = async () => {
    setBanner('');
    const result = await invoke<{ ok: boolean; error?: string; collection?: CollectionSummary }>('docs:create', name);
    if (!result.ok || !result.collection) { setBanner(result.error || ''); return; }
    setName('');
    setSelected(result.collection.id);
    await refreshLists();
  };

  const saveName = async () => {
    if (!current) return;
    setBanner('');
    const result = await invoke<{ ok: boolean; error?: string }>('docs:rename', current.id, rename);
    if (!result.ok) { setBanner(result.error || ''); return; }
    await refreshLists();
  };

  const confirmDelete = async () => {
    if (!pendingDelete) return;
    const id = pendingDelete;
    const result = await invoke<{ ok: boolean; error?: string }>('docs:delete', id);
    if (!result.ok) { setBanner(result.error || ''); return; }
    setPendingDelete(null);
    if (selected === id) setSelected('');
    await refreshLists();
  };

  const takeResult = async (result: { ok?: boolean; error?: string; errors?: string[]; files?: StoredFile[] }) => {
    if (result.ok === false && result.error) setBanner(result.error);
    if (result.errors?.length) setBanner(result.errors.join(' '));
    await refreshLists();
  };

  const addPicked = async () => {
    if (!current) return;
    setBanner('');
    setBusyId(current.id);
    try { await takeResult(await invoke('docs:pick', current.id)); }
    catch (e) { setBanner(e instanceof Error ? e.message : String(e)); }
    finally { setBusyId(''); }
  };

  const addDropped = async (list: File[]) => {
    if (!current) return;
    setBanner('');
    const errors: string[] = [];
    const items: { name: string; data: Uint8Array }[] = [];
    for (const file of list) {
      if (!ACCEPT.test(file.name)) { errors.push(docsCopy.wrongType(file.name)); continue; }
      if (file.size > MAX_DOCUMENT_BYTES) { errors.push(docsCopy.tooBig(file.name)); continue; }
      items.push({ name: file.name, data: new Uint8Array(await file.arrayBuffer()) });
    }
    if (errors.length) setBanner(errors.join(' '));
    if (!items.length) return;
    setBusyId(current.id);
    try { await takeResult(await invoke('docs:add', current.id, items)); }
    catch (e) { setBanner(e instanceof Error ? e.message : String(e)); }
    finally { setBusyId(''); }
  };

  const reindex = async (fileId: string) => {
    if (!current) return;
    setBanner('');
    setBusyId(fileId);
    try {
      const result = await invoke<{ ok: boolean; error?: string }>('docs:reindex', current.id, fileId);
      if (!result.ok && result.error) setBanner(result.error);
      await refreshLists();
    } catch (e) { setBanner(e instanceof Error ? e.message : String(e)); }
    finally { setBusyId(''); }
  };

  const ask = async () => {
    if (!current) return;
    const asked = question.trim();
    if (!asked) { setBanner(docsCopy.needQuestion); return; }
    if (!current.chunks) { setBanner(docsCopy.emptyCollection); return; }
    if (!modelId) { setBanner(docsCopy.noModel); return; }
    setBanner('');
    setAsking(true);
    const id = crypto.randomUUID();
    setTurns((items) => [...items, { id, question: asked, answer: '', passages: [], timings: null, error: '', done: false, note: '' }]);
    setQuestion('');
    const patch = (extra: Partial<AskTurn>) => setTurns((items) => items.map((item) => item.id === id ? { ...item, ...extra } : item));
    try {
      const found = await invoke<{ ok: boolean; error?: string; passages?: Passage[]; embedModel?: string | null; embedBackend?: string | null; rerankModel?: string | null; rerankBackend?: string | null }>('docs:ask', current.id, asked);
      if (!found.ok || !found.passages) { patch({ error: found.error || docsCopy.chatFailed(''), done: true }); return; }
      const note = [found.embedModel, found.rerankModel].filter(Boolean).join(' · ');
      patch({ passages: found.passages, note });
      const result = await streamChat({
        port: settings.routerPort || 9930,
        model: modelId,
        messages: buildDocsMessages(asked, found.passages),
        signal: new AbortController().signal,
        onText: (answer) => patch({ answer }),
      });
      patch({ answer: result.text, timings: result.timings, done: true });
    } catch (e) {
      patch({ error: docsCopy.chatFailed(e instanceof Error ? e.message : String(e)), done: true });
    } finally { setAsking(false); }
  };

  if (preview) {
    return (
      <section>
        <SectionHeader eyebrow={docsCopy.eyebrow} title={docsCopy.title} desc={docsCopy.desc} />
        <Card wide><p><b>{docsCopy.previewTitle}</b> {docsCopy.previewBody}</p></Card>
      </section>
    );
  }

  const embedPct = progress && progress.phase === 'embedding' && progress.chunks > 0 ? (progress.embedded / progress.chunks) * 100 : null;

  return (
    <section className="docs-layout">
      <SectionHeader eyebrow={docsCopy.eyebrow} title={docsCopy.title} desc={docsCopy.desc} />
      {root && <p className="fine muted">{docsCopy.savedAt(root)}</p>}
      {health && !servicesUp && (
        <Card wide>
          <p className="warn">{docsCopy.servicesDown}{health.error ? ` ${health.error}` : ''}</p>
          <Button variant="primary" onClick={() => run('services-start', async () => { await invoke('script:run', 'Start-AI-Services.ps1', []); refreshServices(); }, { log: true })}>{docsCopy.startServices}</Button>
        </Card>
      )}
      {servicesUp && router && !routerUp && (
        <Card wide>
          <p className="warn">{docsCopy.routerDown}</p>
          <Button variant="primary" onClick={() => run('router-start', async () => { await invoke('script:run', 'Start-Local-Models.ps1', []); refreshServices(); }, { log: true })}>{docsCopy.startRouter}</Button>
        </Card>
      )}
      {servicesUp && routerUp && !modelId && (
        <Card wide>
          <p className="warn">{docsCopy.noModel}</p>
          <Button variant="primary" onClick={() => go('models')}>{docsCopy.noModelAction}</Button>
        </Card>
      )}
      {modelId && <p className="muted">{docsCopy.modelLine(modelId)} {docsCopy.slowFirst}</p>}
      {banner && <div className="card wide notice"><p>{banner}</p></div>}

      <Card wide>
        <h3>{docsCopy.newCollection}</h3>
        <div className="row">
          <Field label={docsCopy.name}>
            <TextInput value={name} onChange={(event) => setName(event.target.value)} placeholder={docsCopy.namePlaceholder} />
          </Field>
          <Button variant="primary" onClick={() => void create()}>{docsCopy.create}</Button>
        </div>
      </Card>

      {collections.length === 0 ? <EmptyState title={docsCopy.emptyTitle} text={docsCopy.emptyText} /> : (
        <div className="chip-row">
          {collections.map((item) => (
            <Button key={item.id} variant={item.id === selected ? 'primary' : 'secondary'} onClick={() => setSelected(item.id)}>{item.name}</Button>
          ))}
        </div>
      )}

      {current && (
        <Card wide>
          <div className="row">
            <Field label={docsCopy.rename}>
              <TextInput value={rename} onChange={(event) => setRename(event.target.value)} />
            </Field>
            <Button onClick={() => void saveName()}>{docsCopy.rename}</Button>
            <Button variant="danger" onClick={() => setPendingDelete(current.id)}>{docsCopy.delete}</Button>
          </div>
          <p className="muted">{docsCopy.passages(current.chunks)}</p>
          <div
            className={`docs-drop${hot ? ' hot' : ''}`}
            onDragOver={(event) => { event.preventDefault(); setHot(true); }}
            onDragLeave={() => setHot(false)}
            onDrop={(event) => {
              event.preventDefault();
              setHot(false);
              void addDropped(Array.from(event.dataTransfer.files));
            }}
          >
            <p>{hot ? docsCopy.dropHot : docsCopy.drop}</p>
            <Button variant="primary" loading={busyId === current.id} onClick={() => void addPicked()}><Icon name="folder" size={16} />{docsCopy.add}</Button>
          </div>
          {progress && progress.collectionId === current.id && (
            <div>
              <p>{progressLine(progress)}</p>
              {embedPct !== null && <ProgressBar value={embedPct} label={progressLine(progress)} />}
            </div>
          )}
          <h3 className="subhead">{docsCopy.files}</h3>
          {current.files.length === 0 && <p className="muted">{docsCopy.noFiles}</p>}
          {current.files.map((file) => (
            <div key={file.id} className="docs-file">
              <div>
                <b>{file.name}</b>
                <small className={file.status === 'error' ? 'warn' : 'muted'}>
                  {file.status === 'error' ? `${docsCopy.error}${file.error ? `: ${file.error}` : ''}` : docsCopy.ready}
                  {' · '}{docsCopy.pages(file.pages)}{' · '}{docsCopy.passages(file.chunks)}{' · '}{docsCopy.seconds(file.seconds)}
                </small>
              </div>
              <Button loading={busyId === file.id} onClick={() => void reindex(file.id)}>{docsCopy.reindex}</Button>
            </div>
          ))}
          <Field label={docsCopy.question}>
            <Textarea value={question} onChange={(event) => setQuestion(event.target.value)} rows={3} placeholder={docsCopy.questionPlaceholder} />
          </Field>
          <Button variant="primary" loading={asking} disabled={!servicesUp || !routerUp || !modelId || asking} onClick={() => void ask()}>{docsCopy.askButton}</Button>
        </Card>
      )}

      {turns.map((turn) => {
        const cited = parseCitations(turn.answer, turn.passages.length);
        const cards = turn.passages.filter((passage) => cited.includes(passage.n));
        const speeds = timingPhrases(turn.timings);
        return (
          <Card key={turn.id} wide>
            <p><b>{docsCopy.question}</b> <SafeText text={turn.question} /></p>
            {turn.note && <p className="fine muted">{docsCopy.where}: <SafeText text={turn.note} /></p>}
            {turn.answer && <p className="docs-answer"><SafeText text={turn.answer} /></p>}
            {turn.error && <p className="warn"><SafeText text={turn.error} /></p>}
            {turn.done && turn.answer && !speeds.length && <p className="fine muted">{docsCopy.noSpeed}</p>}
            {speeds.length > 0 && <p className="fine muted">{speeds.join(' · ')}</p>}
            {cards.length > 0 && (
              <div className="docs-passages">
                <b>{docsCopy.cited}</b>
                {cards.map((passage) => (
                  <details key={passage.chunkId} className="docs-passage" open>
                    <summary>{passage.n}. {passageWhere(passage.fileName, passage.page, passage.pageEnd)}</summary>
                    <p><SafeText text={passage.text} /></p>
                    {passage.score !== null && <p className="fine muted">{docsCopy.score(passage.score)}</p>}
                  </details>
                ))}
              </div>
            )}
            {turn.done && turn.answer && cards.length === 0 && <p className="muted">{docsCopy.noCitations}</p>}
          </Card>
        );
      })}

      {pendingDelete && (
        <Modal title={docsCopy.deleteTitle} close={() => setPendingDelete(null)}>
          <p>{docsCopy.deleteBody}</p>
          <div className="row">
            <Button onClick={() => setPendingDelete(null)}>{docsCopy.cancel}</Button>
            <Button variant="danger" onClick={() => void confirmDelete()}>{docsCopy.delete}</Button>
          </div>
        </Modal>
      )}
    </section>
  );
}
