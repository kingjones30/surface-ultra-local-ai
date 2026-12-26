import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent, type FormEvent } from 'react';
import { motion } from 'framer-motion';
import { invoke, preview, type Recipe, type Settings } from '../../bridge';
import { Button } from '../../components/Button';
import { EmptyState } from '../../components/Card';
import { Field, Select, Textarea, TextInput } from '../../components/Controls';
import { Drawer } from '../../components/Drawer';
import { Modal } from '../../components/Feedback';
import { Icon, Spinner } from '../../components/Icon';
import type { Page } from '../../types';
import { fade } from '../../theme/motion';
import { shortcutBlocked } from '../../lib/shortcut';
import { chatCopy } from './copy';
import './chat.css';
import { MarkdownView } from './MarkdownView';
import {
  buildCompletionBody,
  friendlyRouterError,
  hudText,
  imageFileError,
  isAbortError,
  lastUserIndex,
  markFailed,
  markStopped,
  modelPhase,
  modelVision,
  nextSettingsForModel,
  presetDefaults,
  reduceChatStream,
  routerModelLabels,
  shouldPreload,
  showNoModelsNotice,
  titleFromMessage,
  type ModelSnapshot,
} from './protocol';
import { createSseParser } from './sse';
import { loadModels, streamCompletion } from './transport';
import {
  createChat,
  exportChatMarkdown,
  exportFileName,
  sortSummaries,
  summaryMatches,
  toSummary,
  type ChatImage,
  type ChatMessage,
  type ChatRecord,
  type ChatSettings,
  type ChatSummary,
} from '../../../electron/features/chat/store';

interface ListResult { ok: boolean; chats: ChatSummary[]; unreadable: string[]; error?: string }
interface ReadResult { ok: boolean; chat?: ChatRecord; error?: string }
interface WriteResult { ok: boolean; chat?: ChatRecord; error?: string }

function messageShell(role: 'user' | 'assistant', content: string, image: ChatImage | null): ChatMessage {
  return {
    id: crypto.randomUUID(),
    role,
    content,
    reasoning: '',
    image,
    timings: null,
    finish: null,
    stopped: false,
    error: null,
    createdAt: new Date().toISOString(),
  };
}

function baseName(name: string): string {
  const parts = name.split(/[/\\]/);
  return parts[parts.length - 1] || chatCopy.pastedImage;
}

function readDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error(chatCopy.readFailed));
    reader.readAsDataURL(file);
  });
}

function downloadText(filename: string, text: string) {
  const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export function ChatScreen({
  live = !preview,
  settings,
  downloaded,
  go,
}: {
  live?: boolean;
  settings: Settings;
  downloaded: Recipe[];
  go: (page: Page) => void;
}) {
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [unreadable, setUnreadable] = useState<string[]>([]);
  const [listState, setListState] = useState<'loading' | 'ready'>(live ? 'loading' : 'ready');
  const [listError, setListError] = useState<string | null>(null);
  const [active, setActive] = useState<ChatRecord | null>(null);
  const [known, setKnown] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState('');
  const [composer, setComposer] = useState('');
  const [image, setImage] = useState<(ChatImage & { name: string }) | null>(null);
  const [imageNote, setImageNote] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [streamingId, setStreamingId] = useState<string | null>(null);
  const [router, setRouter] = useState<ModelSnapshot | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const [editImage, setEditImage] = useState<ChatImage | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [systemText, setSystemText] = useState('');
  const [tempText, setTempText] = useState('');
  const [maxText, setMaxText] = useState('');
  const [tempInvalid, setTempInvalid] = useState(false);
  const [maxInvalid, setMaxInvalid] = useState(false);

  const activeRef = useRef<ChatRecord | null>(null);
  const downloadedRef = useRef(downloaded);
  const preferredModelRef = useRef<string | null>(null);
  const titleTouched = useRef(false);
  const dirty = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const streamDone = useRef<Promise<void> | null>(null);
  const streamingRef = useRef(false);
  const writing = useRef(false);
  const writeAgain = useRef(false);
  const saveTimer = useRef<number | null>(null);
  const mounted = useRef(true);
  const threadRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  downloadedRef.current = downloaded;

  const commit = (next: ChatRecord | null, save: boolean) => {
    activeRef.current = next;
    setActive(next);
    if (!save || !next || !live) return;
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => { void persistLatest(); }, 400);
  };

  async function persistLatest() {
    if (!live) return;
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = null;
    if (writing.current) { writeAgain.current = true; return; }
    writing.current = true;
    try {
      do {
        writeAgain.current = false;
        const chat = activeRef.current;
        if (!chat) break;
        const res = await invoke<WriteResult>('chat:write', chat);
        if (!mounted.current) break;
        if (!res.ok) { setBanner(res.error || chatCopy.saveFailed); break; }
        const saved = res.chat ?? chat;
        setKnown((prev) => new Set(prev).add(saved.id));
        setChats((prev) => sortSummaries([toSummary(saved), ...prev.filter((item) => item.id !== saved.id)]));
      } while (writeAgain.current);
    } catch (error) {
      if (mounted.current) setBanner(error instanceof Error ? error.message : String(error));
    } finally {
      writing.current = false;
    }
  }

  function applyFields(next: ChatSettings) {
    setSystemText(next.systemPrompt);
    setTempText(next.temperature === null ? '' : String(next.temperature));
    setMaxText(next.maxTokens === null ? '' : String(next.maxTokens));
    setTempInvalid(false);
    setMaxInvalid(false);
  }

  function showChat(chat: ChatRecord, save: boolean) {
    titleTouched.current = !(chat.title === 'New chat' && !chat.messages.some((message) => message.role === 'user'));
    dirty.current = false;
    applyFields(chat.settings);
    preferredModelRef.current = chat.modelId;
    setEditingId(null);
    setRenamingId(null);
    setComposer('');
    setImage(null);
    setImageNote(null);
    commit(chat, save);
  }

  function blankChat(): ChatRecord {
    const recipes = downloadedRef.current;
    const preferred = recipes.find((recipe) => recipe.id === preferredModelRef.current) ?? recipes[0];
    const defaults = presetDefaults(preferred);
    return createChat({
      id: crypto.randomUUID(),
      modelId: preferred?.id ?? null,
      settings: { systemPrompt: '', temperature: defaults.temperature, maxTokens: defaults.maxTokens },
    });
  }

  async function stopStream() {
    const ctrl = abortRef.current;
    if (!ctrl) return;
    ctrl.abort();
    await streamDone.current;
  }

  async function leaveCurrent() {
    await stopStream();
    if (dirty.current || (activeRef.current?.messages.length ?? 0) > 0) await persistLatest();
  }

  async function beginNew() {
    if (!live) return;
    await leaveCurrent();
    titleTouched.current = false;
    dirty.current = false;
    const chat = blankChat();
    applyFields(chat.settings);
    setSettingsOpen(false);
    commit(chat, false);
    setComposer('');
    setImage(null);
    setImageNote(null);
    composerRef.current?.focus();
  }

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      abortRef.current?.abort();
      if (saveTimer.current) window.clearTimeout(saveTimer.current);
    };
  }, []);

  useEffect(() => {
    if (!live) return;
    let cancel = false;
    void (async () => {
      try {
        const res = await invoke<ListResult>('chat:list');
        if (cancel) return;
        if (!res.ok) {
          setListError(res.error || chatCopy.saveFailed);
          setListState('ready');
          showChat(blankChat(), false);
          return;
        }
        setChats(res.chats);
        setUnreadable(res.unreadable);
        setKnown(new Set(res.chats.map((chat) => chat.id)));
        setListState('ready');
        if (res.chats[0]) {
          const read = await invoke<ReadResult>('chat:read', res.chats[0].id);
          if (cancel) return;
          if (read.ok && read.chat) showChat(read.chat, false);
          else showChat(blankChat(), false);
        } else {
          showChat(blankChat(), false);
        }
      } catch (error) {
        if (cancel) return;
        setListError(error instanceof Error ? error.message : String(error));
        setListState('ready');
        showChat(blankChat(), false);
      }
    })();
    return () => { cancel = true; };
    // Saved chats load once when the installed screen opens. blankChat reads the latest recipes from a ref.
  }, [live]);

  useEffect(() => {
    if (!live) return;
    let cancel = false;
    const tick = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void loadModels(settings.routerPort, true).then((snap) => { if (!cancel) setRouter(snap); });
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => { cancel = true; window.clearInterval(timer); };
  }, [live, settings.routerPort]);

  const beginNewRef = useRef<() => Promise<void>>(async () => undefined);
  beginNewRef.current = beginNew;
  useEffect(() => {
    if (!live) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'l' || !event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      if (shortcutBlocked(event.target, composerRef.current)) return;
      if (pendingDelete) return;
      event.preventDefault();
      void beginNewRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [live, pendingDelete]);

  const pinning = useRef(false);
  useEffect(() => {
    if (!stick.current) return;
    const pin = () => {
      const el = threadRef.current;
      if (!el || !stick.current) return;
      pinning.current = true;
      el.scrollTop = el.scrollHeight;
    };
    pin();
    const frame = window.requestAnimationFrame(pin);
    const timer = window.setTimeout(() => { pinning.current = false; }, 60);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      pinning.current = false;
    };
  }, [active?.messages, streaming]);

  const routerLabels = routerModelLabels(router);
  const downloadedIds = new Set(downloaded.map((item) => item.id));
  const recipe = downloaded.find((item) => item.id === active?.modelId);
  const listed = router?.models.find((model) => model.id === active?.modelId) ?? null;
  const vision = modelVision({ routerModel: listed, recipe, router });
  const showDownloadNotice = showNoModelsNotice({ live, downloadedCount: downloaded.length, router });
  const phase = !active?.modelId ? null : !router ? 'checking' : modelPhase({ routerOk: router.ok, listed: !!listed, status: listed?.status ?? null });
  const lastAssistant = [...(active?.messages ?? [])].reverse().find((message) => message.role === 'assistant');
  const hud = hudText(lastAssistant?.timings ?? null);
  const shown = sortSummaries([
    ...chats,
    ...(active && !chats.some((item) => item.id === active.id) ? [toSummary(active)] : []),
  ]).filter((item) => summaryMatches(item, query));

  async function sendFrom(base: ChatRecord, history: ChatMessage[], text: string, attached: ChatImage | null) {
    if (!live || streamingRef.current) return;
    if (tempInvalid || maxInvalid) { setBanner(chatCopy.settingsBlock); return; }
    const model = base.modelId;
    if (!model) { setBanner(chatCopy.needModel); return; }
    const trimmed = text.trim();
    if (!trimmed && !attached) { setBanner(chatCopy.needText); return; }
    let titled = base;
    if (!titleTouched.current && !history.some((message) => message.role === 'user')) {
      const title = titleFromMessage(trimmed, !!attached);
      if (title !== 'New chat') {
        titled = { ...base, title };
        titleTouched.current = true;
      }
    }
    const user = messageShell('user', trimmed, attached);
    const assistant = messageShell('assistant', '', null);
    stick.current = true;
    const next: ChatRecord = { ...titled, messages: [...history, user, assistant], updatedAt: new Date().toISOString() };
    streamingRef.current = true;
    setStreaming(true);
    setStreamingId(assistant.id);
    setBanner(null);
    setComposer('');
    setImage(null);
    setEditingId(null);
    dirty.current = true;
    commit(next, false);
    await persistLatest();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const body = buildCompletionBody({ model, settings: next.settings, messages: [...history, user] });
    const done = (async () => {
      const parser = createSseParser((event) => {
        const current = activeRef.current;
        if (!current) return;
        commit(reduceChatStream(current, assistant.id, event), false);
      });
      try {
        await streamCompletion({
          port: settings.routerPort,
          body,
          signal: ctrl.signal,
          live,
          onText: (chunk) => parser.push(chunk),
        });
        parser.finish();
      } catch (error) {
        parser.finish();
        const current = activeRef.current;
        if (!current) return;
        if (isAbortError(error)) commit(markStopped(current, assistant.id), false);
        else commit(markFailed(current, assistant.id, friendlyRouterError(error, settings.routerPort)), false);
      } finally {
        streamingRef.current = false;
        if (mounted.current) {
          setStreaming(false);
          setStreamingId(null);
        }
        abortRef.current = null;
        await persistLatest();
      }
    })();
    streamDone.current = done;
    await done;
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!activeRef.current) return;
    void sendFrom(activeRef.current, activeRef.current.messages, composer, image);
  }

  async function takeImage(file: File, extra: boolean) {
    if (vision !== true) {
      if (vision === false) setImageNote(chatCopy.visionOff);
      return;
    }
    const problem = imageFileError(file.type, file.size);
    if (problem === 'type') { setImageNote(chatCopy.imageType); return; }
    if (problem === 'size') { setImageNote(chatCopy.imageTooBig); return; }
    try {
      const dataUrl = await readDataUrl(file);
      if (!dataUrl.startsWith(`data:${file.type};base64,`)) { setImageNote(chatCopy.imageType); return; }
      setImage({ mediaType: file.type, dataUrl, name: baseName(file.name) });
      setImageNote(extra ? chatCopy.oneImage : null);
    } catch (error) {
      setImageNote(error instanceof Error ? error.message : chatCopy.readFailed);
    }
  }

  function onDrop(event: DragEvent) {
    event.preventDefault();
    setDragOver(false);
    const files = [...event.dataTransfer.files];
    if (!files.length) return;
    void takeImage(files[0], files.length > 1);
  }

  function onPaste(event: ClipboardEvent) {
    if (vision !== true) return;
    const item = [...event.clipboardData.items].find((entry) => entry.type.startsWith('image/'));
    const file = item?.getAsFile();
    if (!file) return;
    event.preventDefault();
    void takeImage(file, false);
  }

  function pickModel(id: string) {
    preferredModelRef.current = id;
    const chat = activeRef.current;
    if (!chat) return;
    const previous = downloadedRef.current.find((item) => item.id === chat.modelId) ?? null;
    const next = downloadedRef.current.find((item) => item.id === id) ?? null;
    const nextSettings = nextSettingsForModel(chat.settings, previous, next);
    const nextListed = router?.models.find((model) => model.id === id) ?? null;
    if (modelVision({ routerModel: nextListed, recipe: next, router }) === false) { setImage(null); setImageNote(null); }
    dirty.current = true;
    applyFields(nextSettings);
    commit({ ...chat, modelId: id || null, settings: nextSettings, updatedAt: new Date().toISOString() }, true);
    // Start loading it now, not on the first send, so the swap overlaps the typing. This is the Dashboard's load: it
    // keeps always-on models, refuses an iced one and frees the services' memory when needed. The 1 s router poll
    // shows the Loading state; a refusal shows as the banner while this model is still the one picked.
    if (shouldPreload({ live, id, routerOk: router?.ok === true, listed: !!nextListed, status: nextListed?.status ?? null })) {
      void invoke<{ ok: boolean; detail: string }>('dashboard:load', id)
        .then((result) => { if (!result.ok && preferredModelRef.current === id) setBanner(result.detail); })
        .catch(() => undefined);
    }
  }

  async function openSaved(id: string, options?: { skipLeave?: boolean }) {
    if (!live || activeRef.current?.id === id) return;
    if (!options?.skipLeave) await leaveCurrent();
    const res = await invoke<ReadResult>('chat:read', id);
    if (!res.ok || !res.chat) { setBanner(res.error || 'That chat is not on this PC.'); return; }
    showChat(res.chat, false);
  }

  async function waitForWrites() {
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = null;
    writeAgain.current = false;
    while (writing.current) await new Promise((resolve) => setTimeout(resolve, 20));
  }

  async function commitRename(id: string, title: string) {
    const trimmed = title.replace(/[\r\n]+/g, ' ').trim();
    if (!trimmed) { setBanner(chatCopy.needName); return; }
    if (known.has(id)) {
      const res = await invoke<WriteResult>('chat:rename', id, trimmed);
      if (!res.ok || !res.chat) { setBanner(res.error || chatCopy.saveFailed); return; }
      setChats((prev) => sortSummaries(prev.map((item) => (item.id === id ? toSummary(res.chat as ChatRecord) : item))));
      if (activeRef.current?.id === id) {
        titleTouched.current = true;
        commit(res.chat, false);
      }
    } else if (activeRef.current?.id === id) {
      titleTouched.current = true;
      dirty.current = true;
      commit({ ...activeRef.current, title: trimmed.slice(0, 120), updatedAt: new Date().toISOString() }, true);
    }
    setRenamingId(null);
  }

  async function confirmDelete(id: string) {
    const deletingActive = activeRef.current?.id === id;
    if (deletingActive) {
      await stopStream();
      dirty.current = false;
      activeRef.current = null;
    }
    await waitForWrites();
    if (known.has(id)) {
      const res = await invoke<{ ok: boolean; error?: string }>('chat:delete', id);
      if (!res.ok) { setBanner(res.error || chatCopy.saveFailed); setPendingDelete(null); return; }
    }
    const rest = chats.filter((item) => item.id !== id);
    setChats(rest);
    setKnown((prev) => { const next = new Set(prev); next.delete(id); return next; });
    setPendingDelete(null);
    if (!deletingActive) return;
    if (rest[0]) await openSaved(rest[0].id, { skipLeave: true });
    else {
      titleTouched.current = false;
      dirty.current = false;
      showChat(blankChat(), false);
    }
  }

  const userIndex = active ? lastUserIndex(active.messages) : -1;

  return (
    <section className="studio" aria-label={chatCopy.title}>
      <div className="studio-main">
        <header className="studio-head">
          <div>
            <p className="eyebrow">{chatCopy.eyebrow}</p>
            <h2>{chatCopy.title}</h2>
          </div>
          <div className="studio-tools">
            <Select className="studio-model" aria-label={chatCopy.model} value={active?.modelId ?? ''} disabled={!live || streaming || (downloaded.length === 0 && routerLabels.length === 0 && !active?.modelId)} onChange={(event) => pickModel(event.target.value)}>
              {!active?.modelId && <option value="">{live && !router ? chatCopy.checkingRouter : downloaded.length === 0 && routerLabels.length === 0 ? (live ? chatCopy.noModels : chatCopy.previewTitle) : chatCopy.model}</option>}
              {downloaded.map((item) => {
                const status = router?.models.find((model) => model.id === item.id)?.status?.toLowerCase();
                const mark = status === 'loaded' ? ` · ${chatCopy.loaded}` : status === 'loading' ? ` · ${chatCopy.loading}` : '';
                return <option key={item.id} value={item.id}>{item.title}{mark}</option>;
              })}
              {routerLabels.filter((id) => !downloadedIds.has(id)).map((id) => {
                const status = router?.models.find((model) => model.id === id)?.status?.toLowerCase();
                const mark = status === 'loaded' ? ` · ${chatCopy.loaded}` : status === 'loading' ? ` · ${chatCopy.loading}` : '';
                return <option key={id} value={id}>{id}{mark}</option>;
              })}
              {active?.modelId && !downloadedIds.has(active.modelId) && !routerLabels.includes(active.modelId) && (
                <option value={active.modelId}>{active.modelId} · {chatCopy.notOnPc}</option>
              )}
            </Select>
            {phase === 'loaded' && <span className="chip chip-ok">{chatCopy.loaded}</span>}
            {phase === 'loading' && <span className="chip chip-warn studio-load"><Spinner size={14} /> {chatCopy.loading}</span>}
            <Button type="button" variant="secondary" disabled={!live || !active} onClick={() => setSettingsOpen(true)}>{chatCopy.settings}</Button>
            <Button type="button" variant="secondary" disabled={!live || !active?.messages.length} onClick={() => {
              const chat = activeRef.current;
              if (!chat) return;
              void persistLatest().then(() => downloadText(exportFileName(chat.title), exportChatMarkdown(activeRef.current ?? chat)));
            }}>{chatCopy.export}</Button>
          </div>
        </header>
        {live && routerLabels.length > 0 && (
          <ul className="studio-router-models" aria-label={chatCopy.routerModels}>
            {routerLabels.map((id) => <li key={id} title={id}>{id}</li>)}
          </ul>
        )}
        {showDownloadNotice && (
          <div className="studio-empty">
            <p>{chatCopy.noModelsBody}</p>
            <Button type="button" variant="primary" onClick={() => go('models')}>{chatCopy.openModels}</Button>
          </div>
        )}
        {banner && <p className="studio-banner" role="alert">{banner}</p>}
        {listError && <p className="studio-banner" role="alert">{listError}</p>}
        {live && phase === 'checking' && <p className="studio-note" role="status">{chatCopy.checkingRouter}</p>}
        {live && router && !router.ok && <p className="studio-banner" role="status">{router.error || chatCopy.routerDown(settings.routerPort)}</p>}
        {live && router?.ok && phase === 'loading' && <p className="studio-wait" role="status"><Spinner size={14} /> {chatCopy.loading}. {chatCopy.unloadedNote}</p>}
        {live && router?.ok && phase === 'unloaded' && <p className="studio-note" role="status">{chatCopy.unloadedNote}</p>}
        {live && router?.ok && phase === 'failed' && <p className="studio-banner" role="status">{chatCopy.failed}</p>}
        {live && router?.ok && phase === 'unknown' && <p className="studio-note" role="status">{chatCopy.loadStateUnknown}</p>}
        {live && router?.ok && phase === 'missing' && <p className="studio-note" role="status">{chatCopy.notListed}</p>}
        {live && router?.ok && phase === 'other' && listed?.status && <p className="studio-note" role="status">{chatCopy.otherStatus(listed.status)}</p>}
        <div className="studio-thread" ref={threadRef} role="log" aria-busy={streaming || undefined} onScroll={(event) => {
          if (pinning.current) return;
          const el = event.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}>
          {!live && <EmptyState title={chatCopy.previewTitle} text={chatCopy.previewBody} />}
          {live && !active && <EmptyState title={chatCopy.noActiveTitle} text={listState === 'loading' ? chatCopy.loadingChats : chatCopy.noActiveBody} />}
          {live && active && active.messages.length === 0 && <EmptyState title={chatCopy.emptyTitle} text={chatCopy.emptyBody} />}
          {live && active?.messages.map((message) => (
            <motion.article key={message.id} data-role={message.role} className={`studio-msg${message.role === 'user' ? ' studio-msg-user' : ''}`} initial={fade.initial} animate={fade.animate} transition={fade.transition}>
              <p className="studio-who">{message.role === 'user' ? chatCopy.you : chatCopy.assistant}</p>
              {message.role === 'assistant' && message.reasoning && (
                <Thinking text={message.reasoning} />
              )}
              {message.role === 'user' && editingId === message.id ? (
                <div>
                  <Textarea aria-label={chatCopy.edit} value={editText} onChange={(event) => setEditText(event.target.value)} />
                  {editImage && <p className="studio-note">{chatCopy.imageStays} <button type="button" className="ghost" onClick={() => setEditImage(null)}>{chatCopy.removeImage}</button></p>}
                  <div className="row">
                    <Button type="button" variant="primary" onClick={() => {
                      if (!activeRef.current) return;
                      const idx = lastUserIndex(activeRef.current.messages);
                      void sendFrom(activeRef.current, activeRef.current.messages.slice(0, idx), editText, editImage);
                    }}>{chatCopy.editResend}</Button>
                    <Button type="button" variant="ghost" onClick={() => setEditingId(null)}>{chatCopy.cancel}</Button>
                  </div>
                </div>
              ) : (
                <>
                  {message.image && <img className="studio-shot" src={message.image.dataUrl} alt={chatCopy.attachedImage} />}
                  {message.role === 'user' && message.content
                    ? <p className="studio-user-text">{message.content}</p>
                    : message.content && <MarkdownView text={message.content} />}
                </>
              )}
              {streaming && message.id === streamingId && !message.content && !message.reasoning && (
                <p className="studio-wait" role="status"><Spinner size={14} /> {phase === 'loading' || phase === 'unloaded' || phase === 'missing' ? chatCopy.unloadedNote : chatCopy.waiting}</p>
              )}
              {message.finish === 'length' && <p className="studio-note">{chatCopy.lengthStop}</p>}
              {message.stopped && <p className="studio-note">{chatCopy.stopped}</p>}
              {message.error && <p className="studio-banner">{message.error}</p>}
              {message.role === 'user' && message.id === active?.messages[userIndex]?.id && editingId !== message.id && !streaming && (
                <button type="button" className="ghost" onClick={() => { setEditingId(message.id); setEditText(message.content); setEditImage(message.image); }}>{chatCopy.edit}</button>
              )}
            </motion.article>
          ))}
        </div>
        <div className="studio-hud" aria-live="polite">
          <span>{chatCopy.hudGen} <b aria-label={hud.generation === '—' ? undefined : `${hud.generation} ${chatCopy.perSecond}`}>{hud.generation}</b></span>
          <span>{chatCopy.hudPrompt} <b>{hud.prompt}</b></span>
          <span>{chatCopy.hudTokens} <b>{hud.tokens}</b></span>
          {hud.cache && <span title={chatCopy.hudCacheHint}>{chatCopy.hudCache} <b>{hud.cache}</b></span>}
          {hud.drafts && <span>{chatCopy.hudDraft} <b>{hud.drafts}</b></span>}
          {hud.empty && <span className="studio-quiet">{chatCopy.hudEmpty}</span>}
        </div>
        {userIndex >= 0 && !streaming && live && (
          <div className="studio-actions">
            <Button type="button" variant="secondary" onClick={() => {
              if (!activeRef.current) return;
              const idx = lastUserIndex(activeRef.current.messages);
              const user = activeRef.current.messages[idx];
              if (!user) return;
              void sendFrom(activeRef.current, activeRef.current.messages.slice(0, idx), user.content, user.image);
            }}><Icon name="retry" size={16} />{chatCopy.regenerate}</Button>
          </div>
        )}
        <form className={`studio-compose${dragOver ? ' over' : ''}`} onSubmit={onSubmit} onDragOver={(event) => { event.preventDefault(); if (live) setDragOver(true); }} onDragLeave={() => setDragOver(false)} onDrop={onDrop}>
          {image && (
            <div className="studio-chip">
              <img className="studio-shot" src={image.dataUrl} alt={chatCopy.attachedImage} />
              <span>{image.name}</span>
              <button type="button" className="ghost" onClick={() => setImage(null)}>{chatCopy.removeImage}</button>
            </div>
          )}
          <textarea
            ref={composerRef}
            className="field studio-input"
            value={composer}
            disabled={!live || streaming || !active}
            placeholder={chatCopy.placeholder}
            aria-label={chatCopy.placeholder}
            rows={2}
            onChange={(event) => setComposer(event.target.value)}
            onPaste={onPaste}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }
            }}
          />
          <div className="studio-compose-row">
            <div className="studio-actions">
              <Button type="button" variant="secondary" disabled={!live || vision !== true || streaming} onClick={() => {
                const input = document.createElement('input');
                input.type = 'file';
                input.accept = 'image/png,image/jpeg,image/webp,image/gif';
                input.onchange = () => { const file = input.files?.[0]; if (file) void takeImage(file, false); };
                input.click();
              }}>{chatCopy.attach}</Button>
              {streaming
                ? <Button type="button" variant="danger" onClick={() => abortRef.current?.abort()}>{chatCopy.stop}</Button>
                : <Button type="submit" variant="primary" disabled={!live || !active}><Icon name="send" size={16} />{chatCopy.send}</Button>}
            </div>
            <p className="studio-quiet">{chatCopy.shortcuts}</p>
          </div>
          {imageNote && <p className="studio-note">{imageNote}</p>}
          {live && active?.modelId && vision === false && <p className="studio-note">{chatCopy.visionOff}</p>}
          {live && vision === true && !image && <p className="studio-note">{chatCopy.drop}</p>}
        </form>
      </div>
      <aside className="studio-side">
        <Button type="button" variant="primary" disabled={!live} onClick={() => { void beginNew(); }}>{chatCopy.newChat}</Button>
        <TextInput className="studio-search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={chatCopy.search} aria-label={chatCopy.search} disabled={!live} />
        <div className="studio-list">
          {!live && <p className="studio-quiet">{chatCopy.savedInApp}</p>}
          {live && listState === 'loading' && <p className="studio-quiet">{chatCopy.loadingChats}</p>}
          {live && listState === 'ready' && shown.length === 0 && <p className="studio-quiet">{query.trim() ? chatCopy.searchEmpty : chatCopy.noChats}</p>}
          {shown.map((item) => (
            <div className={`studio-item-row${active?.id === item.id ? ' on' : ''}`} key={item.id}>
              {renamingId === item.id ? (
                <TextInput
                  aria-label={chatCopy.rename}
                  value={renameText}
                  autoFocus
                  onChange={(event) => setRenameText(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') { event.preventDefault(); void commitRename(item.id, renameText); }
                    if (event.key === 'Escape') setRenamingId(null);
                  }}
                  placeholder={chatCopy.renamePlaceholder}
                />
              ) : (
                <button type="button" className="studio-item" onClick={() => { void openSaved(item.id); }}>
                  <b>{item.title}</b>
                  <small>{item.modelId || '—'}</small>
                </button>
              )}
              {live && renamingId !== item.id && (
                <div className="studio-item-actions">
                  <button type="button" className="ghost studio-icon" aria-label={chatCopy.rename} onClick={() => { setRenamingId(item.id); setRenameText(item.title); }}><Icon name="file" size={15} /></button>
                  <button type="button" className="ghost studio-icon" aria-label={chatCopy.delete} onClick={() => setPendingDelete(item.id)}><Icon name="trash" size={15} /></button>
                </div>
              )}
            </div>
          ))}
        </div>
        {live && unreadable.length > 0 && <p className="studio-note">{chatCopy.unreadable(unreadable.length)}</p>}
      </aside>

      {settingsOpen && active && (
        <Drawer title={chatCopy.settings} close={() => setSettingsOpen(false)}>
          <p className="studio-note">{chatCopy.settingsNote}</p>
          <div className="form">
            <Field label={chatCopy.systemPrompt} note={chatCopy.systemNote}>
              <Textarea value={systemText} onChange={(event) => {
                const value = event.target.value;
                setSystemText(value);
                const chat = activeRef.current;
                if (!chat) return;
                dirty.current = true;
                commit({ ...chat, settings: { ...chat.settings, systemPrompt: value }, updatedAt: new Date().toISOString() }, true);
              }} />
            </Field>
            <Field label={chatCopy.temperature} note={chatCopy.temperatureNote(presetDefaults(recipe).temperature === null ? '' : String(presetDefaults(recipe).temperature))}>
              <TextInput inputMode="decimal" value={tempText} aria-invalid={tempInvalid || undefined} onChange={(event) => {
                const value = event.target.value;
                setTempText(value);
                const chat = activeRef.current;
                if (!chat) return;
                if (!value.trim()) {
                  setTempInvalid(false);
                  dirty.current = true;
                  commit({ ...chat, settings: { ...chat.settings, temperature: null }, updatedAt: new Date().toISOString() }, true);
                  return;
                }
                const num = Number(value);
                if (!Number.isFinite(num)) { setTempInvalid(true); return; }
                setTempInvalid(false);
                dirty.current = true;
                commit({ ...chat, settings: { ...chat.settings, temperature: num }, updatedAt: new Date().toISOString() }, true);
              }} />
              {tempInvalid && <span className="studio-banner">{chatCopy.tempInvalid}</span>}
            </Field>
            <Field label={chatCopy.maxTokens} note={chatCopy.maxTokensNote}>
              <TextInput inputMode="numeric" value={maxText} aria-invalid={maxInvalid || undefined} onChange={(event) => {
                const value = event.target.value;
                setMaxText(value);
                const chat = activeRef.current;
                if (!chat) return;
                if (!value.trim()) {
                  setMaxInvalid(false);
                  dirty.current = true;
                  commit({ ...chat, settings: { ...chat.settings, maxTokens: null }, updatedAt: new Date().toISOString() }, true);
                  return;
                }
                if (!/^[1-9]\d*$/.test(value.trim())) { setMaxInvalid(true); return; }
                setMaxInvalid(false);
                dirty.current = true;
                commit({ ...chat, settings: { ...chat.settings, maxTokens: Number(value.trim()) }, updatedAt: new Date().toISOString() }, true);
              }} />
              {maxInvalid && <span className="studio-banner">{chatCopy.maxInvalid}</span>}
            </Field>
          </div>
        </Drawer>
      )}
      {pendingDelete && (
        <Modal title={chatCopy.deleteTitle} close={() => setPendingDelete(null)}>
          <p>{chatCopy.deleteBody}</p>
          <div className="row">
            <Button type="button" variant="danger" onClick={() => { void confirmDelete(pendingDelete); }}>{chatCopy.deleteConfirm}</Button>
            <Button type="button" variant="ghost" onClick={() => setPendingDelete(null)}>{chatCopy.cancel}</Button>
          </div>
        </Modal>
      )}
    </section>
  );
}

function Thinking({ text }: { text: string }) {
  const [open, setOpen] = useState(true);
  return (
    <div className="studio-think">
      <button type="button" className="ghost studio-think-btn" aria-expanded={open} onClick={() => setOpen((value) => !value)}>{chatCopy.thinking}</button>
      {open && <MarkdownView text={text} />}
    </div>
  );
}
