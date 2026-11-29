import { useEffect, useState, type ReactNode } from 'react';
import { invoke, preview } from '../../bridge';
import { Card, SectionHeader } from '../../components/Card';
import { Sparkline } from '../../components/Sparkline';
import { Skeleton } from '../../components/Feedback';
import { formatBytes } from '../../../electron/features/doctor/reduce';
import type { MonitorSample } from '../../../electron/features/monitor/parse';
import { createTicker } from '../../lib/ticker';
import { monitorCopy } from './copy';
import { numericSeries, remember, remembered, type GpuSample } from './history';
import { Missing } from './Missing';
import './monitor.css';

function pretty(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function Trend({ values, label }: { values: number[]; label: string }) {
  if (values.length < 2) return <span className="muted">{monitorCopy.noReadings}</span>;
  return <Sparkline values={values} label={label} />;
}

function Tile({ label, children, wide }: { label: string; children: ReactNode; wide?: boolean }) {
  return (
    <Card className={wide ? 'mon-span-2' : ''}>
      <span className="stat-label">{label}</span>
      {children}
    </Card>
  );
}

export function Monitor() {
  const [sample, setSample] = useState<MonitorSample | null>(null);
  const [history, setHistory] = useState<GpuSample[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (preview) return;
    let stopped = false;
    let busy = false;
    const tick = async () => {
      if (busy || stopped) return;
      busy = true;
      try {
        const next = await invoke<MonitorSample>('monitor:sample');
        if (stopped) return;
        const point: GpuSample = {
          at: Date.now(),
          utilization: next.gpu.utilization,
          memoryUsedMiB: next.gpu.memoryUsedMiB,
          temperatureC: next.gpu.temperatureC,
          powerW: next.gpu.powerW,
        };
        setSample(next);
        setHistory(remember(point));
        setError(null);
      } catch (err) {
        if (!stopped) setError(err instanceof Error ? err.message : String(err));
      } finally { busy = false; }
    };
    const ticker = createTicker(() => { void tick(); }, 2000, (fn, ms) => window.setInterval(fn, ms), (id) => window.clearInterval(id));
    const onVis = () => { if (document.hidden) ticker.stop(); else ticker.start(); };
    setHistory(remembered());
    if (!document.hidden) ticker.start();
    document.addEventListener('visibilitychange', onVis);
    return () => { stopped = true; ticker.stop(); document.removeEventListener('visibilitychange', onVis); };
  }, []);

  const gpu = sample?.gpu;
  const utilSeries = numericSeries(history, 'utilization');
  const memSeries = numericSeries(history, 'memoryUsedMiB');
  const tempSeries = numericSeries(history, 'temperatureC');
  const powerSeries = numericSeries(history, 'powerW');
  const reason = preview ? monitorCopy.preview : (error ?? monitorCopy.waiting);
  const loading = !preview && !sample && !error;

  return (
    <section>
      <SectionHeader eyebrow={monitorCopy.eyebrow} title={monitorCopy.title} desc={monitorCopy.desc} />
      {preview && <p className="muted">{monitorCopy.preview}</p>}
      {error && !preview && <p className="warn">{error}</p>}
      <div className="mon-grid">
        <Tile label={monitorCopy.utilization} wide>
          {loading ? <Skeleton height={44} width="40%" /> : gpu?.utilization === null || !gpu ? (
            <Missing reason={gpu?.notes.utilization || gpu?.unavailable || reason} />
          ) : (
            <div className="mon-value">{pretty(gpu.utilization)}<span className="mon-unit">%</span></div>
          )}
          {gpu?.name && <p className="mon-name">{gpu.name}</p>}
          <div className="mon-sub">
            {preview || loading ? <span className="muted">{monitorCopy.noReadings}</span> : <Trend values={utilSeries} label={monitorCopy.utilization} />}
            <span className="fine muted">{monitorCopy.window}</span>
          </div>
        </Tile>
        <Tile label={monitorCopy.memory}>
          {loading ? <Skeleton height={44} width="70%" /> : <MemoryLine sample={sample} previewReason={reason} />}
          {!preview && !loading && <Trend values={memSeries} label={monitorCopy.memory} />}
        </Tile>
        <Tile label={monitorCopy.temperature}>
          {loading ? <Skeleton height={44} width="40%" /> : gpu?.temperatureC === null || !gpu ? <Missing reason={gpu?.notes.temperature || gpu?.unavailable || reason} /> : <div className="mon-value">{pretty(gpu.temperatureC)}<span className="mon-unit">°C</span></div>}
          {!preview && !loading && <Trend values={tempSeries} label={monitorCopy.temperature} />}
        </Tile>
        <Tile label={monitorCopy.power}>
          {loading ? <Skeleton height={44} width="40%" /> : gpu?.powerW === null || !gpu ? <Missing reason={gpu?.notes.power || gpu?.unavailable || reason} /> : <div className="mon-value">{pretty(gpu.powerW)}<span className="mon-unit">W</span></div>}
          {!preview && !loading && <Trend values={powerSeries} label={monitorCopy.power} />}
        </Tile>
        <Tile label={monitorCopy.router} wide>
          {loading ? <Skeleton height={44} width="60%" /> : <RouterLine sample={sample} previewReason={reason} />}
        </Tile>
        <Tile label={monitorCopy.services}>
          {loading ? <Skeleton height={44} width="60%" /> : <ServicesLine sample={sample} previewReason={reason} />}
        </Tile>
        <Tile label={monitorCopy.free}>
          {loading ? <Skeleton height={44} width="50%" /> : sample?.disk.freeBytes === null || !sample ? <Missing reason={sample?.disk.freeReason || reason} /> : <div className="mon-value">{formatBytes(sample.disk.freeBytes)}</div>}
        </Tile>
        <Tile label={monitorCopy.folder}>
          {loading ? <Skeleton height={44} width="50%" /> : sample?.disk.folderBytes === null || !sample ? <Missing reason={sample?.disk.folderReason || reason} /> : <div className="mon-value">{formatBytes(sample.disk.folderBytes)}</div>}
        </Tile>
      </div>
    </section>
  );
}

function MemoryLine({ sample, previewReason }: { sample: MonitorSample | null; previewReason: string }) {
  const gpu = sample?.gpu;
  if (!gpu) return <Missing reason={previewReason} />;
  const used = gpu.memoryUsedMiB;
  const total = gpu.memoryTotalMiB;
  if (used === null && total === null) return <Missing reason={gpu.notes.memory || gpu.unavailable || previewReason} />;
  return (
    <div className="mon-value" style={{ fontSize: 28 }}>
      {used === null ? <Missing reason={gpu.notes.memory || 'nvidia-smi did not report memory used.'} /> : used.toLocaleString()}
      <span className="mon-unit">{monitorCopy.memoryOf}</span>
      {total === null ? <Missing reason={gpu.notes.memory || 'nvidia-smi did not report memory total.'} /> : total.toLocaleString()}
      <span className="mon-unit">MiB</span>
    </div>
  );
}

function RouterLine({ sample, previewReason }: { sample: MonitorSample | null; previewReason: string }) {
  if (!sample) return <Missing reason={previewReason} />;
  const router = sample.router;
  if (!router.reachable) return <p className="mon-name">{router.error || monitorCopy.stopped}</p>;
  const loaded = router.loaded[0];
  const loading = router.loading;
  let line = monitorCopy.idle;
  if (loaded?.state === 'sleeping') line = monitorCopy.asleep(loaded.id);
  else if (loaded) line = monitorCopy.loaded(loaded.id);
  else if (loading) line = loading.stage ? monitorCopy.loadingStage(loading.id, loading.stage) : monitorCopy.loading(loading.id);
  return (
    <>
      <p className="ok">{monitorCopy.running}</p>
      <p className="mon-name">{line}</p>
      {loading && (
        loading.percent === null
          ? <Missing reason="The router has not reported a load percent yet." />
          : <div className="progress" role="progressbar" aria-valuenow={loading.percent} aria-valuemin={0} aria-valuemax={100} aria-label={line}><span style={{ width: `${loading.percent}%` }} /></div>
      )}
      <p className="muted">
        {router.memoryBytes === null
          ? <Missing reason={router.memoryReason || 'Process memory is unavailable.'} />
          : formatBytes(router.memoryBytes)}
      </p>
    </>
  );
}

function ServicesLine({ sample, previewReason }: { sample: MonitorSample | null; previewReason: string }) {
  if (!sample) return <Missing reason={previewReason} />;
  const services = sample.services;
  if (!services.running) return <p className="mon-name">{services.error || monitorCopy.stopped}</p>;
  const npu = services.npuReady === true
    ? monitorCopy.npuReady
    : services.npuReady === false
      ? `${monitorCopy.npuNotReady}${services.npuError ? ` ${services.npuError}` : ''}`
      : monitorCopy.npuUnknown;
  return (
    <>
      <p className="ok">{monitorCopy.running}</p>
      <p className="mon-name">{npu}</p>
      {services.loaded.length
        ? <ul className="mon-list">{services.loaded.map((name) => <li key={name}>{name}</li>)}</ul>
        : <p className="muted">{monitorCopy.noneLoaded}</p>}
    </>
  );
}
