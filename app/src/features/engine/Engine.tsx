import { useCallback, useEffect, useState } from 'react';
import { invoke, preview, type Brand } from '../../bridge';
import { engineCopy } from '../../copy/engine';
import { Button } from '../../components/Button';
import { Card, PageFooter, SectionHeader } from '../../components/Card';
import { Icon } from '../../components/Icon';
import type { RunFn } from '../../types';

export function Engine({ brand, run, go }: { brand: Brand; run: RunFn; go: () => void }) {
  const [st, setSt] = useState<any>(null);
  const [msg, setMsg] = useState('');
  const refresh = useCallback(() => { if (!preview) invoke('engine:status').then(setSt).catch(() => undefined); }, []);
  useEffect(refresh, [refresh]);
  return (
    <section>
      <SectionHeader eyebrow={engineCopy.eyebrow} title={engineCopy.title} desc={engineCopy.desc} />
      <Card wide>
        <h3>{st?.present ? engineCopy.ready : engineCopy.folder}</h3>
        <p className="muted">{preview ? engineCopy.unknown : st?.engineDir ?? engineCopy.unknown}</p>
        {brand.engineUrl
          ? <Button variant="primary" onClick={() => run('engine', async () => { const r = await invoke<any>('engine:download'); setMsg(r.ok ? engineCopy.downloaded : typeof r.error === 'string' && r.error && r.error !== 'not-published' ? engineCopy.downloadFailedWhy(r.error) : engineCopy.downloadFailed); refresh(); })}>{engineCopy.download}</Button>
          : <p className="warn">{engineCopy.unpublished}</p>}
        {msg && <p>{msg}</p>}
      </Card>
      <div className="grid">
        <Card hover><h3>{engineCopy.haveTitle}</h3><p>{engineCopy.haveBody}</p>
          <Button variant="primary" onClick={() => run('pick', async () => { const r = await invoke<any>('engine:pick'); setMsg(r.ok ? engineCopy.using(r.engineDir) : r.error ?? engineCopy.noFolder); refresh(); })}><Icon name="folder" size={16} />{engineCopy.choose}</Button></Card>
        <Card hover><h3>{engineCopy.buildTitle}</h3><p>{engineCopy.buildBody}</p>
          <Button variant="primary" onClick={() => run('build', () => invoke('script:run', 'Build-LlamaCpp.ps1', []))}><Icon name="build" size={16} />{engineCopy.build}</Button></Card>
      </div>
      <PageFooter><Button variant="primary" onClick={go}>{engineCopy.continue}<Icon name="arrow" size={17} /></Button></PageFooter>
    </section>
  );
}
