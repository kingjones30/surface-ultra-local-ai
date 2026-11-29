import { useCallback, useEffect, useState } from 'react';
import { invoke, preview, type Brand } from '../bridge';
import { Button } from '../components/Button';
import { Card, PageFooter, SectionHeader } from '../components/Card';
import { Icon } from '../components/Icon';
import type { RunFn } from '../types';

export function Engine({ brand, run, go }: { brand: Brand; run: RunFn; go: () => void }) {
  const [st, setSt] = useState<any>(null); const [msg, setMsg] = useState('');
  const refresh = useCallback(() => { if (!preview) invoke('engine:status').then(setSt).catch(() => undefined); }, []);
  useEffect(refresh, [refresh]);
  return (
    <section>
      <SectionHeader title="AI engine" desc="Every model runs on one engine (llama.cpp). Pick how to get it." />
      <Card wide>
        <h3>{st?.present ? 'Engine is ready' : 'Engine folder'}</h3>
        <p className="muted">{preview ? '—' : st?.engineDir ?? '—'}</p>
        {brand.engineUrl
          ? <Button variant="primary" onClick={() => run('engine', async () => { const r = await invoke<any>('engine:download'); setMsg(r.ok ? 'Engine downloaded and unpacked.' : 'Engine download did not finish — see Logs.'); refresh(); })}>Download the ready-made engine</Button>
          : <p className="warn">The ready-made engine is not published yet. Use one of the two options below.</p>}
        {msg && <p>{msg}</p>}
      </Card>
      <div className="grid">
        <Card hover><h3>Use an engine folder I already have</h3><p>Pick a folder that contains llama-server.exe.</p>
          <Button variant="primary" onClick={() => run('pick', async () => { const r = await invoke<any>('engine:pick'); setMsg(r.ok ? `Using ${r.engineDir}` : r.error ?? 'No folder picked.'); refresh(); })}><Icon name="folder" size={16} />Choose folder…</Button></Card>
        <Card hover><h3>Build it myself (advanced)</h3><p>Builds the pinned CUDA engine. This takes a while and needs the build tools — anything missing is printed in Logs.</p>
          <Button variant="primary" onClick={() => run('build', () => invoke('script:run', 'Build-LlamaCpp.ps1', []))}><Icon name="build" size={16} />Build the engine</Button></Card>
      </div>
      <PageFooter><Button variant="primary" onClick={go}>Continue to models<Icon name="arrow" size={17} /></Button></PageFooter>
    </section>
  );
}
