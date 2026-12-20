import { useState } from 'react';
import { invoke, preview, settingsChanged, type Brand } from '../../bridge';
import { engineCopy } from '../../copy/engine';
import { Button } from '../../components/Button';
import { Card, Chip, PageFooter, SectionHeader } from '../../components/Card';
import { ProgressBar } from '../../components/Feedback';
import { Icon, Spinner } from '../../components/Icon';
import type { RunFn } from '../../types';
import { engineProgressText, engineUpdateWords, useEngine } from './useEngine';

export function Engine({ brand, run, go }: { brand: Brand; run: RunFn; go: () => void }) {
  const engine = useEngine();
  const [msg, setMsg] = useState('');
  const [advanced, setAdvanced] = useState(false);
  const st = engine.status;
  const recommended = st?.recommendedDir ?? st?.engineDir ?? '';
  const shown = engineProgressText(engine.progress);
  const published = !!brand.engineUrl;

  const download = () => run('engine', async () => {
    setMsg('');
    if (await engine.download()) setMsg(engineCopy.downloaded);
  });
  const update = () => run('engine', async () => {
    setMsg('');
    const r = await engine.update();
    if (r?.ok) setMsg(engineUpdateWords(r));
  });
  const useRecommended = () => run('engine', async () => {
    setMsg('');
    if (await engine.useRecommended()) setMsg(engineCopy.using(recommended));
  });
  const pick = () => run('pick', async () => {
    const r = await invoke<{ ok: boolean; engineDir?: string; error?: string }>('engine:pick');
    setMsg(r.ok && r.engineDir ? engineCopy.using(r.engineDir) : r.error ?? engineCopy.noFolder);
    if (r.ok) settingsChanged();
    await engine.refresh();
  });

  return (
    <section>
      <SectionHeader eyebrow={engineCopy.eyebrow} title={engineCopy.title} desc={engineCopy.desc} />
      <Card wide>
        {st?.present ? (
          <>
            <h3 className="row"><span className="ok-icon"><Icon name="checkmark" size={18} strokeWidth={2.5} /></span>{engineCopy.ready}</h3>
            <p className="muted">{engineCopy.readyBody(st.engineDir)}{st.installedTag ? ` ${engineCopy.installedTag(st.installedTag)}` : ''}</p>
            {st.update && (
              <>
                <h3 className="row">{engineCopy.updateTitle(st.update.tag)}<Chip tone="ok">{engineCopy.recommended}</Chip></h3>
                <p>{engineCopy.updateBody}</p>
                <Button variant="primary" size="big" loading={engine.installing} disabled={engine.installing || preview} onClick={() => void update()}>
                  <Icon name="download" size={18} />{engineCopy.update}
                </Button>
              </>
            )}
            {published && st.installedByApp === false && <p className="muted">{engineCopy.notOurs}</p>}
          </>
        ) : (
          <>
            <h3 className="row">{engineCopy.missingTitle}{published && <Chip tone="ok">{engineCopy.recommended}</Chip>}</h3>
            <p>{preview ? engineCopy.unknown : engineCopy.missingBody(st?.engineDir ?? recommended)}</p>
            {published
              ? (
                <Button variant="primary" size="big" loading={engine.installing} disabled={engine.installing || preview} onClick={() => void download()}>
                  <Icon name="download" size={18} />{engineCopy.download}
                </Button>
              )
              : <p className="warn">{engineCopy.unpublished}</p>}
          </>
        )}
        {engine.installing && (
          <div className="overall" role="status">
            <span><Spinner size={13} /> {shown?.text ?? engineCopy.starting}</span>
            <ProgressBar value={shown?.value ?? 2} label={engineCopy.download} />
            <b>{shown ? `${shown.value}%` : ''}</b>
          </div>
        )}
        {engine.error && <p className="warn">{engine.error}</p>}
        {msg && !engine.error && <p className="ok" role="status">{msg}</p>}
      </Card>

      <Button variant="ghost" aria-expanded={advanced} onClick={() => setAdvanced((v) => !v)}>
        <Icon name={advanced ? 'chevronDown' : 'chevron'} size={16} />{engineCopy.otherWays}
      </Button>
      {advanced && (
        <div className="grid">
          <Card hover>
            <h3>{engineCopy.haveTitle}</h3>
            <p>{engineCopy.haveBody}</p>
            {recommended && <p className="fine muted">{engineCopy.recommendedFolder(recommended)}</p>}
            <div className="row">
              <Button variant="primary" disabled={engine.installing} onClick={() => void pick()}><Icon name="folder" size={16} />{engineCopy.choose}</Button>
              {st && recommended && st.engineDir.toLowerCase() !== recommended.toLowerCase() && (
                <Button disabled={engine.installing} onClick={() => void useRecommended()}>{engineCopy.useRecommended}</Button>
              )}
            </div>
          </Card>
          <Card hover>
            <h3>{engineCopy.buildTitle}</h3>
            <p>{engineCopy.buildBody}</p>
            <Button disabled={engine.installing} onClick={() => run('build', () => invoke('script:run', 'Build-LlamaCpp.ps1', []), { log: true })}><Icon name="build" size={16} />{engineCopy.build}</Button>
          </Card>
        </div>
      )}
      <PageFooter><Button variant="primary" onClick={go}>{engineCopy.continue}<Icon name="arrow" size={17} /></Button></PageFooter>
    </section>
  );
}
