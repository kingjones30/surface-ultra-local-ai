import { useState } from 'react';
import { invoke, preview, type Progress, type Recipe } from '../bridge';
import { fmtEta, fmtGB, fmtSpeed } from '../lib/format';
import { familyGradient } from '../lib/models';
import { Button } from '../components/Button';
import { Chip, SectionHeader } from '../components/Card';
import { Icon } from '../components/Icon';
import { ProgressRing } from '../components/ProgressRing';
import { motion } from 'framer-motion';

type FileState = Record<string, { present: boolean; partBytes: number; size: number }>;

export function Models({ recipes, progress, fileState, freeBytes, refresh, setDetail, brand, catalogMeta }: {
  recipes: Recipe[]; progress: Record<string, Progress>; fileState: FileState;
  freeBytes: number | null; refresh: () => void; setDetail: (r: Recipe) => void; brand: { repoUrl: string };
  catalogMeta?: { source: 'live' | 'bundled'; updatedAt: string | null };
}) {
  const [errs, setErrs] = useState<Record<string, string>>({});
  void brand;
  if (!recipes.length) return (<section><SectionHeader title="Models gallery" />
    <div className="card wide"><p>No recipes could be read. In the app this list comes from the recipe catalog that ships with it.</p></div></section>);

  const start = async (r: Recipe) => {
    setErrs((x) => ({ ...x, [r.id]: '' }));
    const need = r.files.filter((f) => !fileState[f.saveAs]?.present);
    const bytes = need.reduce((a, f) => a + f.size - (fileState[f.saveAs]?.partBytes ?? 0), 0);
    if (freeBytes !== null && freeBytes < bytes) { setErrs((x) => ({ ...x, [r.id]: 'Not enough free space for this download. Free some space, then try again.' })); return; }
    if (preview) { setErrs((x) => ({ ...x, [r.id]: 'Downloads are unavailable in preview.' })); return; }
    const res = await invoke<{ ok: boolean; error?: string }>('models:download', r.id);
    if (!res.ok && res.error) setErrs((x) => ({ ...x, [r.id]: res.error! })); refresh();
  };

  return (
    <section>
      <SectionHeader title="Models gallery" desc={`One model loads at a time. Shared files are downloaded once.${freeBytes === null ? '' : ` Free space: ${fmtGB(freeBytes)}.`}`} />
      {catalogMeta?.source === 'live' && catalogMeta.updatedAt && <p className="muted">Recipes updated {new Date(catalogMeta.updatedAt).toLocaleDateString()}</p>}
      <div className="grid models-grid">
        {recipes.map((r, i) => {
          const done = recipes.length > 0 && r.files.every((f) => fileState[f.saveAs]?.present);
          const total = r.files.reduce((a, f) => a + f.size, 0);
          const got = r.files.reduce((a, f) => a + (fileState[f.saveAs]?.present ? f.size : Math.max(fileState[f.saveAs]?.partBytes ?? 0, progress[`${r.id}:${f.saveAs}`]?.received ?? 0)), 0);
          const pct = total ? (got / total) * 100 : 0;
          const live = r.files.map((f) => progress[`${r.id}:${f.saveAs}`]).find((p) => p && (p.state === 'downloading' || p.state === 'verifying'));
          const [ga, gb] = familyGradient(r);
          return (
            <motion.article key={r.id} className="card model hoverable" initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }}
              transition={{ delay: i * 0.06, duration: 0.35 }} whileHover={{ y: -5 }}>
              <div className="model-band" style={{ background: `linear-gradient(120deg, ${ga}, ${gb})` }}>
                <span className="model-band-title">{r.title}</span>
                {r.copilot.vision && <span className="vision-badge"><Icon name="eye" size={13} />Vision</span>}
              </div>
              <div className="model-body">
                <div className="model-top">
                  <p className="model-summary">{r.summary}</p>
                  <ProgressRing pct={done ? 100 : pct} gradient={[ga, gb]} size={92} />
                </div>
                {r.highlight && <span className="highlight-pill"><Icon name="gauge" size={14} />{r.highlight}</span>}
                <div className="chip-row">
                  <Chip><Icon name="disk" size={13} />{fmtGB(total)} to download</Chip>
                  <Chip><Icon name="memory" size={13} />About {r.memoryGB} GB when loaded</Chip>
                </div>
                {live && <p className="muted live-line">{fmtSpeed(live.bytesPerSec)} · {fmtEta(live.etaSec)} · {live.state}</p>}
                {errs[r.id] && <p className="warn">{errs[r.id]}</p>}
                <div className="row wrap card-actions">
                  {done
                    ? <Chip tone="ok"><Icon name="checkmark" size={13} strokeWidth={2.5} /> Downloaded</Chip>
                    : <Button variant="primary" onClick={() => start(r)}><Icon name="download" size={16} />{pct > 0 ? 'Resume download' : 'Download'}</Button>}
                  {!done && live && <>
                    <Button onClick={() => r.files.forEach((f) => invoke('models:pause', r.id, f.saveAs))}><Icon name="pause" size={15} />Pause</Button>
                    <Button onClick={() => r.files.forEach((f) => invoke('models:cancel', r.id, f.saveAs))}>Cancel</Button>
                  </>}
                  <Button onClick={() => setDetail(r)}>Details<Icon name="chevron" size={15} /></Button>
                  {done && <Button variant="danger" onClick={async () => { await invoke('models:delete', r.id); refresh(); }}><Icon name="trash" size={15} />Delete</Button>}
                </div>
              </div>
            </motion.article>
          );
        })}
      </div>
    </section>
  );
}
