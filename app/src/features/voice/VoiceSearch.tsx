import { useCallback, useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { bridge, invoke, preview, type Recipe, type Settings } from '../../bridge';
import { voiceCopy } from './copy';
import { Button } from '../../components/Button';
import { Card, Chip, SectionHeader } from '../../components/Card';
import { ProgressBar } from '../../components/Feedback';
import { Icon } from '../../components/Icon';
import { computeNpuSteps, NPU_HEADLINES, parseSetupProgress, TENSORRT_DOWNLOAD_URL, type NpuFileState } from '../../lib/npu';
import type { Page, RunFn } from '../../types';
import { Assistant } from './Assistant';
import './voice.css';

interface FileStateResult extends NpuFileState {
  servicesDir: string; servicesPort: number; tensorRtDir: string; tensorRtWheel: string | null;
}
interface HealthResult { running: boolean; npuReady?: boolean; npuError?: string | null; error?: string; servicesPort?: number }

function basename(p: string): string { return p.split(/[\\/]/).pop() ?? p; }

function StateRow({ label, present, unknownLabel }: { label: string; present: boolean | null; unknownLabel: string }) {
  return (
    <div className="checkrow">
      <span className={present ? 'dot ok' : 'dot unknown'}>{present ? <Icon name="checkmark" size={16} strokeWidth={2.5} /> : '?'}</span>
      <div><b>{label}</b><small>{present === null ? unknownLabel : present ? voiceCopy.present : voiceCopy.missing}</small></div>
    </div>
  );
}

export function VoiceSearch({ run, busy, settings, downloaded, go }: { run: RunFn; busy: string; settings: Settings; downloaded: Recipe[]; go: (page: Page) => void }) {
  const [files, setFiles] = useState<FileStateResult | null>(null);
  const [zip, setZip] = useState('');
  const [health, setHealth] = useState<HealthResult | null>(null);
  const [startupOn, setStartupOn] = useState<boolean | null>(null);
  const [setupLines, setSetupLines] = useState<string[]>([]);
  const [setupRunning, setSetupRunning] = useState(false);
  const setupLinesRef = useRef<string[]>([]);
  const setupActiveRef = useRef(false);
  const [msg, setMsg] = useState('');

  const refreshFiles = useCallback(async () => {
    if (preview) return;
    try { setFiles(await invoke<FileStateResult>('npu:state')); } catch { setFiles(null); }
  }, []);
  const refreshHealth = useCallback(async () => {
    if (preview) return;
    try { setHealth(await invoke<HealthResult>('services:health')); } catch (e) { setHealth({ running: false, error: String(e) }); }
  }, []);

  useEffect(() => {
    void refreshFiles(); void refreshHealth();
    if (preview || !bridge) return;
    invoke<{ on: boolean }>('npu:startupStatus').then((r) => setStartupOn(r.on)).catch(() => setStartupOn(null));
    const t = setInterval(() => { void refreshHealth(); }, 8000);
    return () => clearInterval(t);
  }, [refreshFiles, refreshHealth]);

  useEffect(() => {
    if (!bridge) return;
    return bridge.onLog((line) => {
      if (!setupActiveRef.current) return;
      setupLinesRef.current = [...setupLinesRef.current.slice(-200), line];
      setSetupLines(setupLinesRef.current);
    });
  }, []);

  const { steps, allDone } = computeNpuSteps(files, { preview, hasZip: Boolean(zip) });
  const progress = parseSetupProgress(setupLines);
  const servicesPort = files?.servicesPort ?? health?.servicesPort ?? 9940;
  const running = health?.running === true;

  const pickZip = async () => {
    if (preview) return;
    try {
      const r = await invoke<{ ok: boolean; path?: string }>('npu:pickZip');
      if (r.ok && r.path) { setZip(r.path); setMsg(''); }
    } catch (e) { setMsg(voiceCopy.pickerFailed(String(e))); }
  };

  const startSetup = () => {
    setupLinesRef.current = [];
    setupActiveRef.current = true;
    setSetupLines([]);
    setSetupRunning(true);
    void run('npu-setup', async () => {
      const args = zip ? ['-TensorRtZip', zip] : [];
      const code = await invoke<number>('script:run', 'Setup-NPU.ps1', args);
      await refreshFiles();
      if (code !== 0) setMsg(voiceCopy.setupFailed);
    }).finally(() => { setSetupRunning(false); setupActiveRef.current = false; });
  };

  return (
    <section>
      <SectionHeader eyebrow={voiceCopy.eyebrow} title={voiceCopy.title} desc={voiceCopy.desc} />
      <Assistant run={run} settings={settings} downloaded={downloaded} go={go} />
      <p>{voiceCopy.lead}</p>
      {(files?.servicesPort ?? health?.servicesPort) != null && <p>{voiceCopy.local(servicesPort)}</p>}
      <div className="chip-row">
        {NPU_HEADLINES.map((h) => <Chip key={h.label}>{h.label}: {h.value}</Chip>)}
      </div>
      {preview && <div className="card wide notice"><p><b>{voiceCopy.previewTitle}</b> {voiceCopy.previewBody}</p></div>}
      {msg && <div className="card wide notice"><p>{msg}</p></div>}

      <h3 className="subhead">{voiceCopy.setup}</h3>
      <Card wide>
        <div className="list">
          <StateRow label={voiceCopy.tensor} present={preview || files === null ? null : files.tensorRtUnpacked} unknownLabel={preview ? voiceCopy.previewUnknown : voiceCopy.checking} />
          <StateRow label={voiceCopy.venv} present={preview || files === null ? null : files.venvPresent} unknownLabel={preview ? voiceCopy.previewUnknown : voiceCopy.checking} />
          <StateRow label={voiceCopy.weights} present={preview || files === null ? null : files.weightsPresent} unknownLabel={preview ? voiceCopy.previewUnknown : voiceCopy.checking} />
          <StateRow label={voiceCopy.compiled} present={preview || files === null ? null : files.compiledPresent} unknownLabel={preview ? voiceCopy.previewUnknown : voiceCopy.checking} />
        </div>
        {files?.weights && (
          <div className="chip-row">{files.weights.map((w) => <Chip key={w.label} tone={w.present ? 'ok' : 'muted'}>{w.label}: {w.present ? voiceCopy.weightPresent : voiceCopy.weightMissing}</Chip>)}</div>
        )}
        <p className="fine muted">{preview ? voiceCopy.pathsPreview : files ? voiceCopy.servicesFolder(files.servicesDir) : voiceCopy.pathsReading}</p>

        <h4>{voiceCopy.stepTensor}</h4>
        <p>{voiceCopy.tensorBody}</p>
        <p>{steps[0].detail}</p>
        <div className="row">
          <Button variant="primary" disabled={preview} onClick={() => { if (!preview) invoke('npu:openTensorRt').catch((e) => setMsg(String(e))); }}>
            <Icon name="external" size={16} />{voiceCopy.openNvidia}
          </Button>
          <Button disabled={preview} onClick={pickZip}><Icon name="folder" size={16} />{voiceCopy.chooseZip}</Button>
        </div>
        <p className="fine muted">{voiceCopy.downloadPage}: {TENSORRT_DOWNLOAD_URL}{zip ? ` · ${voiceCopy.chosen}: ${basename(zip)}` : ''}</p>

        <h4>{voiceCopy.stepSetup}</h4>
        <p>{steps[1].detail}</p>
        <p>{voiceCopy.setupBody}</p>
        {(setupRunning || setupLines.length > 0) && (
          <div>
            <ProgressBar value={progress.pct} label={progress.label} />
            <span className="muted">{progress.label} · {progress.pct}%</span>
          </div>
        )}
        <div className="row">
          <Button variant="primary" loading={setupRunning || busy === 'npu-setup'} disabled={preview || setupRunning || (!zip && !files?.tensorRtUnpacked)} onClick={startSetup}>
            <Icon name="voice" size={16} />{voiceCopy.setupButton}
          </Button>
          <Button disabled={preview} onClick={() => void refreshFiles()}>{voiceCopy.refresh}</Button>
        </div>
        {!preview && !zip && !files?.tensorRtUnpacked && <p className="warn">{voiceCopy.needZip}</p>}

        <h4>{voiceCopy.stepDone}</h4>
        {allDone ? (
          <motion.p className="ok" initial={{ scale: 0.6, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ type: 'spring', stiffness: 260, damping: 16 }}>
            <Icon name="checkmark" size={18} strokeWidth={2.5} /> {voiceCopy.done}
          </motion.p>
        ) : <p>{steps[2].detail}</p>}
      </Card>

      <h3 className="subhead">{voiceCopy.services}</h3>
      <Card wide>
        <p className={running ? 'ok' : 'muted'}>
          {preview ? voiceCopy.previewUnknown : health === null ? voiceCopy.checking : running
            ? voiceCopy.running(servicesPort, health.npuReady ? voiceCopy.npuReady : voiceCopy.npuNot(health.npuError ?? ''))
            : voiceCopy.stopped(health.error ?? '')}
        </p>
        <div className="row">
          <Button variant="primary" disabled={preview || running} onClick={() => run('services-start', async () => { await invoke('script:run', 'Start-AI-Services.ps1', []); await refreshHealth(); }, { log: true })}>{voiceCopy.start}</Button>
          <Button disabled={preview || !running} onClick={() => run('services-stop', async () => { await invoke('script:run', 'Stop-AI-Services.ps1', []); await refreshHealth(); }, { log: true })}>{voiceCopy.stop}</Button>
          <Button disabled={preview} onClick={() => void refreshHealth()}>{voiceCopy.refresh}</Button>
        </div>
        <div className="row">
          <span className="muted">{voiceCopy.signIn}</span>
          <Button disabled={preview || startupOn === null} onClick={async () => {
            const next = !startupOn;
            try { const r = await invoke<{ on: boolean }>('npu:setStartup', next); setStartupOn(r.on); } catch (e) { setMsg(String(e)); }
          }}>{startupOn ? voiceCopy.signOn : voiceCopy.signOff}</Button>
        </div>
        <p className="fine muted">{voiceCopy.signNote}</p>
      </Card>
    </section>
  );
}
