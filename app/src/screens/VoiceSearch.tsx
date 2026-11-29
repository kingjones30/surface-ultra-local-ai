import { useCallback, useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { bridge, invoke, preview } from '../bridge';
import { Button } from '../components/Button';
import { Card, Chip, SectionHeader } from '../components/Card';
import { Icon } from '../components/Icon';
import { computeNpuSteps, NPU_HEADLINES, parseSetupProgress, TENSORRT_DOWNLOAD_URL, type NpuFileState } from '../lib/npu';
import type { RunFn } from '../types';

interface FileStateResult extends NpuFileState {
  servicesDir: string; servicesPort: number; tensorRtDir: string; tensorRtWheel: string | null;
}
interface HealthResult { running: boolean; npuReady?: boolean; npuError?: string | null; error?: string; servicesPort?: number }

function basename(p: string): string { return p.split(/[\\/]/).pop() ?? p; }

function encodeWav(samples: Float32Array, sampleRate: number): Uint8Array {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const writeStr = (off: number, s: string) => { for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); };
  writeStr(0, 'RIFF'); view.setUint32(4, 36 + samples.length * 2, true); writeStr(8, 'WAVE');
  writeStr(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  writeStr(36, 'data'); view.setUint32(40, samples.length * 2, true);
  samples.forEach((s, i) => view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, s)) * 0x7fff, true));
  return new Uint8Array(buffer);
}
function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(bin);
}
function base64ToObjectUrl(base64: string, mime: string): string {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return URL.createObjectURL(new Blob([bytes], { type: mime || 'audio/wav' }));
}

/** Records `seconds` of microphone audio as WAV. Rejects with a plain message. */
async function recordWav(seconds: number, onStart: () => void): Promise<{ base64: string }> {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('Microphone recording is not available here.');
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const Ctx: typeof AudioContext | undefined = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) { stream.getTracks().forEach((t) => t.stop()); throw new Error('Audio capture is not available here.'); }
  const ctx = new Ctx();
  try {
    const source = ctx.createMediaStreamSource(stream);
    const processor = ctx.createScriptProcessor(4096, 1, 1);
    const chunks: Float32Array[] = [];
    let length = 0;
    processor.onaudioprocess = (e) => { const data = e.inputBuffer.getChannelData(0); chunks.push(new Float32Array(data)); length += data.length; };
    source.connect(processor); processor.connect(ctx.destination);
    onStart();
    await new Promise((r) => setTimeout(r, seconds * 1000));
    processor.disconnect(); source.disconnect();
    const samples = new Float32Array(length);
    let off = 0;
    for (const c of chunks) { samples.set(c, off); off += c.length; }
    return { base64: bytesToBase64(encodeWav(samples, ctx.sampleRate)) };
  } finally {
    stream.getTracks().forEach((t) => t.stop());
    void ctx.close().catch(() => undefined);
  }
}

function StateRow({ label, present, unknownLabel }: { label: string; present: boolean | null; unknownLabel: string }) {
  return (
    <div className="checkrow">
      <span className={present ? 'dot ok' : 'dot unknown'}>{present ? <Icon name="checkmark" size={16} strokeWidth={2.5} /> : '?'}</span>
      <div><b>{label}</b><small>{present === null ? unknownLabel : present ? 'Present' : 'Not found yet'}</small></div>
    </div>
  );
}

export function VoiceSearch({ run, busy }: { run: RunFn; busy: string }) {
  const [files, setFiles] = useState<FileStateResult | null>(null);
  const [zip, setZip] = useState('');
  const [health, setHealth] = useState<HealthResult | null>(null);
  const [startupOn, setStartupOn] = useState<boolean | null>(null);
  const [setupLines, setSetupLines] = useState<string[]>([]);
  const [setupRunning, setSetupRunning] = useState(false);
  const setupLinesRef = useRef<string[]>([]);
  const setupActiveRef = useRef(false);
  const [msg, setMsg] = useState('');

  const [sentence, setSentence] = useState('');
  const [speaking, setSpeaking] = useState(false);
  const [speech, setSpeech] = useState<{ url: string; audioSeconds: number | null; processingSeconds: number | null; model: string | null; backend: string | null } | null>(null);
  const [speechErr, setSpeechErr] = useState('');

  const [recording, setRecording] = useState(false);
  const [transcript, setTranscript] = useState<{ text: string; model: string | null; backend: string | null; durationSeconds: number | null; processingSeconds: number | null } | null>(null);
  const [transcribeErr, setTranscribeErr] = useState('');

  const [query, setQuery] = useState('');
  const [docText, setDocText] = useState('');
  const [ranking, setRanking] = useState(false);
  const [rank, setRank] = useState<{ model: string | null; backend: string | null; results: { index: number; score: number }[] } | null>(null);
  const [rankErr, setRankErr] = useState('');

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

  useEffect(() => () => { if (speech?.url) URL.revokeObjectURL(speech.url); }, [speech?.url]);

  const { steps, allDone } = computeNpuSteps(files, { preview, hasZip: Boolean(zip) });
  const progress = parseSetupProgress(setupLines);
  const servicesPort = files?.servicesPort ?? health?.servicesPort ?? 9940;
  const running = health?.running === true;
  const tryDisabled = preview || !running;

  const pickZip = async () => {
    if (preview) return;
    try {
      const r = await invoke<{ ok: boolean; path?: string }>('npu:pickZip');
      if (r.ok && r.path) { setZip(r.path); setMsg(''); }
    } catch (e) { setMsg(`Could not open the file picker: ${String(e)}`); }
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
      if (code !== 0) setMsg('Setup did not finish — see Logs, then try again. Finished steps are kept when you re-run.');
    }).finally(() => { setSetupRunning(false); setupActiveRef.current = false; });
  };

  const speak = async () => {
    setSpeechErr(''); setSpeech(null);
    if (!sentence.trim()) { setSpeechErr('Type a sentence first.'); return; }
    setSpeaking(true);
    try {
      const r = await invoke<any>('services:speech', sentence.trim());
      if (!r.ok) { setSpeechErr(r.error ?? 'The services did not answer.'); return; }
      setSpeech({ url: base64ToObjectUrl(r.audioBase64, r.mime), audioSeconds: r.audioSeconds, processingSeconds: r.processingSeconds, model: r.model, backend: r.backend });
    } catch (e) { setSpeechErr(String(e)); } finally { setSpeaking(false); }
  };

  const record = async () => {
    setTranscribeErr(''); setTranscript(null); setRecording(false);
    try {
      const { base64 } = await recordWav(3, () => setRecording(true));
      setRecording(false);
      const r = await invoke<any>('services:transcribe', base64, 'recording.wav');
      if (!r.ok) { setTranscribeErr(r.error ?? 'The services did not answer.'); return; }
      setTranscript({ text: r.text, model: r.model, backend: r.backend, durationSeconds: r.durationSeconds, processingSeconds: r.processingSeconds });
    } catch (e) {
      setRecording(false);
      const name = e instanceof DOMException ? e.name : '';
      setTranscribeErr(name === 'NotAllowedError'
        ? 'Microphone permission was not given, so nothing was recorded. Allow the microphone, then try again.'
        : e instanceof Error && e.message ? e.message : String(e));
    }
  };

  const doRank = async () => {
    setRankErr(''); setRank(null);
    const documents = docText.split('\n').map((d) => d.trim()).filter(Boolean);
    if (!query.trim()) { setRankErr('Type a query first.'); return; }
    if (documents.length < 2) { setRankErr('Paste at least two lines of text, one per line.'); return; }
    setRanking(true);
    try {
      const r = await invoke<any>('services:rerank', query.trim(), documents);
      if (!r.ok) { setRankErr(r.error ?? 'The services did not answer.'); return; }
      setRank({ model: r.model, backend: r.backend, results: r.results });
    } catch (e) { setRankErr(String(e)); } finally { setRanking(false); }
  };

  const docs = docText.split('\n').map((d) => d.trim()).filter(Boolean);

  return (
    <section>
      <SectionHeader title="Voice & Search" desc="Speech and search that run beside your chat model, not instead of it." />
      <p>The laptop&apos;s NPU runs speech-to-text, text-to-speech and search models beside the GPU chat model, so the GPU stays free for chatting.</p>
      <p>Everything below runs on this PC over <span className="hl">http://127.0.0.1:{servicesPort}</span> — start the services, then try the tools.</p>
      <div className="chip-row">
        {NPU_HEADLINES.map((h) => <Chip key={h.label}>{h.label}: {h.value}</Chip>)}
      </div>
      {preview && <div className="card wide notice"><p><b>Unavailable in preview.</b> Setup, services and the tools below run in the installed app. No sample results are shown here.</p></div>}
      {msg && <div className="card wide notice"><p>{msg}</p></div>}

      <h3 className="subhead">Set up</h3>
      <Card wide>
        <div className="list">
          <StateRow label="TensorRT unpacked" present={preview || files === null ? null : files.tensorRtUnpacked} unknownLabel={preview ? 'Unavailable in preview' : 'Checking…'} />
          <StateRow label="Python environment (services\.venv)" present={preview || files === null ? null : files.venvPresent} unknownLabel={preview ? 'Unavailable in preview' : 'Checking…'} />
          <StateRow label="Model weights" present={preview || files === null ? null : files.weightsPresent} unknownLabel={preview ? 'Unavailable in preview' : 'Checking…'} />
          <StateRow label="Compiled NPU files" present={preview || files === null ? null : files.compiledPresent} unknownLabel={preview ? 'Unavailable in preview' : 'Checking…'} />
        </div>
        {files?.weights && (
          <div className="chip-row">{files.weights.map((w) => <Chip key={w.label} tone={w.present ? 'ok' : 'muted'}>{w.label}: {w.present ? 'present' : 'missing'}</Chip>)}</div>
        )}
        <p className="fine muted">{preview ? 'Paths are read in the installed app.' : files ? `Services folder: ${files.servicesDir}` : 'Reading the same paths the setup script uses…'}</p>

        <h4>1 · Get NVIDIA TensorRT</h4>
        <p>NVIDIA&apos;s licence requires you to download TensorRT yourself — this app cannot fetch it for you. On NVIDIA&apos;s page, sign in, accept the licence and download TensorRT for Windows on Arm64, then choose the zip here.</p>
        <p>{steps[0].detail}</p>
        <div className="row">
          <Button variant="primary" disabled={preview} onClick={() => { if (!preview) invoke('npu:openTensorRt').catch((e) => setMsg(String(e))); }}>
            <Icon name="external" size={16} />Open NVIDIA&apos;s download page
          </Button>
          <Button disabled={preview} onClick={pickZip}><Icon name="folder" size={16} />Choose the downloaded zip…</Button>
        </div>
        <p className="fine muted">Download page: {TENSORRT_DOWNLOAD_URL}{zip ? ` · Chosen: ${basename(zip)}` : ''}</p>

        <h4>2 · Set up the NPU</h4>
        <p>{steps[1].detail}</p>
        <p>It downloads several GB of models and compiles the NPU files once, which takes a while. Live output appears in the log drawer; finished steps are kept if you run it again.</p>
        {(setupRunning || setupLines.length > 0) && (
          <div>
            <div className="overall"><div className="bar"><span style={{ width: `${progress.pct}%` }} /></div><span className="muted">{progress.label} · {progress.pct}%</span></div>
          </div>
        )}
        <div className="row">
          <Button variant="primary" loading={setupRunning || busy === 'npu-setup'} disabled={preview || setupRunning || (!zip && !files?.tensorRtUnpacked)} onClick={startSetup}>
            <Icon name="voice" size={16} />Set up the NPU
          </Button>
          <Button disabled={preview} onClick={() => void refreshFiles()}>Refresh status</Button>
        </div>
        {!preview && !zip && !files?.tensorRtUnpacked && <p className="warn">Choose the TensorRT zip in step 1 first (or finish unpacking it), then this button enables.</p>}

        <h4>3 · Done</h4>
        {allDone ? (
          <motion.p className="ok" initial={{ scale: 0.6, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ type: 'spring', stiffness: 260, damping: 16 }}>
            <Icon name="checkmark" size={18} strokeWidth={2.5} /> Done — the NPU is set up.
          </motion.p>
        ) : <p>{steps[2].detail}</p>}
      </Card>

      <h3 className="subhead">Services</h3>
      <Card wide>
        <p className={running ? 'ok' : 'muted'}>
          {preview ? 'Unavailable in preview' : health === null ? 'Checking…' : running
            ? `Running on http://127.0.0.1:${servicesPort} · ${health.npuReady ? 'NPU ready' : `NPU not ready${health.npuError ? `: ${health.npuError}` : ''}`}`
            : `Stopped${health.error ? ` — ${health.error}` : ''}`}
        </p>
        <div className="row">
          <Button variant="primary" disabled={preview || running} onClick={() => run('services-start', async () => { await invoke('script:run', 'Start-AI-Services.ps1', []); await refreshHealth(); })}>Start</Button>
          <Button disabled={preview || !running} onClick={() => run('services-stop', async () => { await invoke('script:run', 'Stop-AI-Services.ps1', []); await refreshHealth(); })}>Stop</Button>
          <Button disabled={preview} onClick={() => void refreshHealth()}>Refresh</Button>
        </div>
        <div className="row">
          <span className="muted">Start with the router at sign-in:</span>
          <Button disabled={preview || startupOn === null} onClick={async () => {
            const next = !startupOn;
            try { const r = await invoke<{ on: boolean }>('npu:setStartup', next); setStartupOn(r.on); } catch (e) { setMsg(String(e)); }
          }}>{startupOn ? 'On — turn off' : 'Off — turn on'}</Button>
        </div>
        <p className="fine muted">This adds a separate sign-in shortcut for the services, alongside the router&apos;s own shortcut on the Home page.</p>
      </Card>

      <h3 className="subhead">Try it</h3>
      {preview
        ? <Card wide><p><b>Unavailable in preview.</b> Speaking, recording and ranking call the running services from the installed app.</p></Card>
        : !running && <p className="warn">Start the services above first — these tools call them and show only real responses.</p>}
      <div className="grid">
        <Card hover>
          <h3><Icon name="speak" size={17} /> Speak</h3>
          <p>Type a sentence and hear it spoken by the services.</p>
          <label className="form"><span className="muted">Sentence</span>
            <input value={sentence} onChange={(e) => setSentence(e.target.value)} placeholder="Type a sentence…" disabled={tryDisabled} />
          </label>
          <div className="row"><Button variant="primary" loading={speaking} disabled={tryDisabled || speaking} onClick={speak}>Speak</Button></div>
          {speechErr && <p className="warn">{speechErr}</p>}
          {speech && (
            <div>
              <audio controls autoPlay src={speech.url} style={{ width: '100%' }} />
              <p className="muted">{speech.audioSeconds !== null ? `${speech.audioSeconds}s of audio` : 'Audio length not reported'}{speech.processingSeconds !== null ? ` · took ${speech.processingSeconds}s` : ''}{speech.model ? ` · ${speech.model}` : ''}{speech.backend ? ` (${speech.backend})` : ''}</p>
            </div>
          )}
        </Card>

        <Card hover>
          <h3><Icon name="mic" size={17} /> Record &amp; transcribe</h3>
          <p>We will ask for microphone permission, record 3 seconds, then send that recording to the services on this PC to transcribe.</p>
          <div className="row"><Button variant="primary" loading={recording} disabled={tryDisabled || recording} onClick={record}>
            <Icon name="mic" size={16} />{recording ? 'Recording…' : 'Allow microphone & record 3 seconds'}
          </Button></div>
          {transcribeErr && <p className="warn">{transcribeErr}</p>}
          {transcript && (
            <div>
              <p>{transcript.text || '(no speech heard)'}</p>
              <p className="muted">{transcript.durationSeconds !== null ? `${transcript.durationSeconds}s recorded` : ''}{transcript.processingSeconds !== null ? ` · transcribed in ${transcript.processingSeconds}s` : ''}{transcript.model ? ` · ${transcript.model}` : ''}{transcript.backend ? ` (${transcript.backend})` : ''}</p>
            </div>
          )}
        </Card>

        <Card hover>
          <h3><Icon name="search" size={17} /> Rank</h3>
          <p>Paste text, one line per passage, then ask a question — the services score which lines answer it best.</p>
          <div className="form">
            <label>Query<input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="What do pandas eat?" disabled={tryDisabled} /></label>
            <label>Lines of text<textarea value={docText} onChange={(e) => setDocText(e.target.value)} rows={5} placeholder={'One passage per line…'} disabled={tryDisabled} style={{ background: 'var(--panel)', border: '1px solid var(--line)', color: 'var(--text)', borderRadius: 10, padding: '11px 12px', font: 'inherit', width: '100%', resize: 'vertical' }} /></label>
          </div>
          <div className="row"><Button variant="primary" loading={ranking} disabled={tryDisabled || ranking} onClick={doRank}>Rank</Button></div>
          {rankErr && <p className="warn">{rankErr}</p>}
          {rank && (
            <div>
              <p className="muted">{rank.model ?? 're-ranker'}{rank.backend ? ` (${rank.backend})` : ''}</p>
              <div className="list">{rank.results.map((r) => (
                <div key={r.index} className="checkrow"><span className="dot ok">{r.index + 1}</span>
                  <div><b>Score {r.score.toFixed(4)}</b><small>{docs[r.index] ?? ''}</small></div>
                </div>
              ))}</div>
            </div>
          )}
        </Card>
      </div>
    </section>
  );
}
