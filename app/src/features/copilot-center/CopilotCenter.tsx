import { useCallback, useEffect, useState } from 'react';
import { bridge, invoke, preview } from '../../bridge';
import { Button } from '../../components/Button';
import { Chip, EmptyState, SectionHeader } from '../../components/Card';
import { Skeleton } from '../../components/Feedback';
import { useShell } from '../shell';
import { AutoCard } from './AutoCard';
import { copilotCenterCopy as copy } from './copy';
import type { DecoratedProvider } from '../../../electron/features/copilot-center/logic';
import { AUTO_MODEL_ID, type AutoStatus } from '../../../electron/features/copilot/auto';

interface ToolsPayload {
  ok: boolean;
  error?: string;
  missing?: boolean;
  names: string[];
  servers: Record<string, { command?: string; args?: string[]; type?: string; url?: string }>;
}

const css = `
.cc-block{margin:20px 0}
.cc-tool{display:flex;flex-direction:column;gap:8px}
.cc-out{white-space:pre-wrap;max-height:220px;overflow:auto;font-size:12.5px}
`;

export function CopilotCenter() {
  const shell = useShell();
  const [providers, setProviders] = useState<DecoratedProvider[] | null>(null);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [tools, setTools] = useState<ToolsPayload | null>(null);
  const [busy, setBusy] = useState('');
  const [log, setLog] = useState('');
  const [auto, setAuto] = useState<AutoStatus | null>(null);

  const load = useCallback(async () => {
    if (preview) return;
    try {
      const listed = await invoke<{ ok: boolean; missing?: boolean; providers: DecoratedProvider[]; error: string | null }>('copilot-center:providers');
      setProviders(listed.providers ?? []);
      setMissing(Boolean(listed.missing));
      setError(listed.ok ? '' : (listed.error ?? ''));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setProviders([]);
    }
    setAuto(await invoke<AutoStatus>('copilot:auto-status').catch(() => null));
    try {
      const next = await invoke<ToolsPayload>('copilot-center:tools');
      setTools(next);
    } catch (e) {
      setTools({ ok: false, error: e instanceof Error ? e.message : String(e), names: [], servers: {} });
    }
  }, []);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!bridge) return undefined;
    return bridge.on('copilot-center:install-log', (payload) => {
      const row = payload as { line?: string; done?: boolean };
      if (row.line) setLog((prev) => `${prev}${row.line}\n`);
      if (row.done) setBusy('');
    });
  }, []);

  const remove = async (id: string) => {
    setBusy(id);
    try {
      const result = await invoke<{ ok: boolean; error?: string; reopened?: boolean }>('copilot-center:remove', id);
      setNotice(result.ok ? (result.reopened === false ? copy.reopenedFail : copy.removed) : (result.error ?? copy.closeFirst));
      await load();
    } catch (err) { setNotice(err instanceof Error ? err.message : String(err)); } finally { setBusy(''); }
  };

  const repairAll = () => shell.run('copilot', async () => {
    const result = await invoke<{ ok: boolean; error?: string; reopened?: boolean }>('copilot-center:repair-all');
    setNotice(result.ok ? (result.reopened === false ? copy.reopenedFail : copy.repairDone) : (result.error ?? copy.closeFirst));
    await load();
    if (result.ok) shell.markCopilotConnected();
  });

  const setAutoOn = (on: boolean) => shell.run('copilot', async () => {
    const result = await invoke<{ ok: boolean; error?: string; reopened?: boolean }>('copilot:auto-set', on);
    setNotice(result.ok ? (result.reopened === false ? copy.reopenedFail : on ? copy.autoOnDone : copy.autoOffDone) : (result.error ?? copy.closeFirst));
    await load();
  });

  const addTool = async (id: string) => {
    setBusy(id);
    try {
      const result = await invoke<{ ok: boolean; error?: string; changed?: boolean; reopened?: boolean }>('copilot-center:mcp-add', id);
      setNotice(result.ok ? (result.reopened === false ? copy.reopenedFail : result.changed ? copy.added : copy.kept) : (result.error ?? copy.closeFirst));
      await load();
    } catch (err) { setNotice(err instanceof Error ? err.message : String(err)); } finally { setBusy(''); }
  };

  const install = async (id: string) => {
    setLog('');
    setBusy(`install:${id}`);
    try {
      const result = await invoke<{ ok: boolean; error?: string }>('copilot-center:install', id);
      if (!result.ok && result.error) setNotice(result.error);
    } catch (err) { setNotice(err instanceof Error ? err.message : String(err)); } finally { setBusy(''); }
  };

  if (preview) {
    return (
      <section>
        <SectionHeader eyebrow={copy.eyebrow} title={copy.title} desc={copy.desc} />
        <EmptyState title={copy.previewTitle} text={copy.previewBody} />
      </section>
    );
  }

  const isAuto = (provider: DecoratedProvider) => provider.models.some((model) => model.modelId === AUTO_MODEL_ID);
  const autoOn = Boolean(auto?.on) && (providers ?? []).some(isAuto);
  const others = (providers ?? []).filter((provider) => !isAuto(provider));
  const serverIds = tools?.servers ? Object.keys(tools.servers) : [];

  return (
    <section>
      <style>{css}</style>
      <SectionHeader eyebrow={copy.eyebrow} title={copy.title} desc={copy.desc} />
      {error && <p className="warn">{error}</p>}
      {notice && <p>{notice}</p>}
      {notice === copy.closeFirst && (
        <div className="row">
          <Button onClick={() => void shell.run('close', async () => {
            const r = await invoke<{ ok: boolean }>('copilot:close').catch(() => ({ ok: false }));
            setNotice(r.ok ? copy.closedNow : copy.couldNotClose);
          })}>{copy.closeForMe}</Button>
        </div>
      )}
      <div className="row">
        <Button variant="primary" disabled={!!busy || !!shell.busy} onClick={() => void repairAll()}>{copy.repairAll}</Button>
        <p className="fine muted">{copy.repairAllHelp}</p>
      </div>
      {auto && !missing && <AutoCard auto={auto} on={autoOn} disabled={!!busy || !!shell.busy} onChange={(on) => void setAutoOn(on)} />}
      <h3 className="subhead">{copy.providers}</h3>
      {missing && <p className="muted">{copy.providersMissing}</p>}
      {providers === null && !error && <div aria-busy="true"><Skeleton height={44} /><div style={{ height: 8 }} /><Skeleton height={44} /></div>}
      {providers && others.length === 0 && !missing && !error && <p className="muted">{copy.providersEmpty}</p>}
      <div className="grid">
        {others.map((provider) => (
          <article key={provider.id} className="card">
            <h3>{provider.name}</h3>
            <p className="fine">{provider.models.map((model) => model.displayName).join(', ') || '—'}</p>
            <div className="chip-row">
              <Chip tone={provider.pointsAtRouter ? 'ok' : 'warn'}>{provider.pointsAtRouter ? copy.pointsHere : provider.baseUrl ? copy.pointsElsewhere(provider.baseUrl) : copy.noUrl}</Chip>
              <Chip tone={provider.recipeDownloaded ? 'ok' : 'muted'}>{!provider.knownRecipe ? copy.unknownRecipe : provider.recipeDownloaded ? copy.downloaded : copy.notDownloaded}</Chip>
              {provider.models.some((model) => model.vision) && <Chip>{copy.vision}</Chip>}
            </div>
            <Button variant="danger" loading={busy === provider.id} disabled={!!busy} onClick={() => void remove(provider.id)}>{copy.remove}</Button>
          </article>
        ))}
      </div>

      <h3 className="subhead">{copy.tools}</h3>
      <p>{copy.toolsLead}</p>
      {tools && !tools.ok && tools.error && <p className="warn">{tools.error}</p>}
      <div className="grid">
        {serverIds.map((id) => {
          const added = tools?.names.includes(id) ?? false;
          const server = tools?.servers[id];
          const installCommand = copy.installCommand[id];
          return (
            <article key={id} className="card cc-tool">
              <h3>{id}</h3>
              <p>{copy.blurbs[id] ?? id}</p>
              <Chip tone={added ? 'ok' : 'muted'}>{added ? copy.added : copy.notAdded}</Chip>
              {server?.command && <p className="fine muted">{copy.command}: {server.command} {(server.args ?? []).join(' ')}</p>}
              {installCommand && <p className="fine">{copy.localNote} <span className="muted">{installCommand}</span></p>}
              <div className="row">
                <Button variant="primary" loading={busy === id} disabled={!!busy} onClick={() => void addTool(id)}>{copy.add}</Button>
                {installCommand && <Button loading={busy === `install:${id}`} disabled={!!busy} onClick={() => void install(id)}>{copy.install}</Button>}
                {busy === `install:${id}` && <Button onClick={() => void invoke('copilot-center:install-stop')}>{copy.stop}</Button>}
              </div>
              {added && <p className="fine muted">{copy.kept}</p>}
            </article>
          );
        })}
      </div>
      {log && <div className="card wide"><h3>{copy.output}</h3><pre className="cc-out">{log}</pre></div>}

      <h3 className="subhead">{copy.skillsTitle}</h3>
      <p>{copy.skillsLead}</p>
      <div className="grid">
        {copy.skills.map((skill) => <article key={skill.name} className="card"><h3>{skill.name}</h3><p>{skill.body}</p></article>)}
      </div>
      <h3 className="subhead">{copy.plugins}</h3>
      <div className="grid">
        {copy.pluginList.map((plugin) => <article key={plugin.name} className="card"><h3>{plugin.name}</h3><p>{plugin.body}</p></article>)}
      </div>
    </section>
  );
}
