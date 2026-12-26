import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { invoke, preview, type Progress, type Recipe } from '../../bridge';
import { fmtEta, fmtGB, fmtSpeed } from '../../lib/format';
import { fitsThisPc, gpuBudget, recipeFit, type GpuBudget } from '../../lib/fit';
import { familyGradient, isThinking, monogramOf, speedOf, tagsOf } from '../../lib/models';
import { modelsCopy } from '../../copy/models';
import { Button } from '../../components/Button';
import { EmptyState, SectionHeader } from '../../components/Card';
import { Icon } from '../../components/Icon';
import { stagger } from '../../theme/motion';

type FileState = Record<string, { present: boolean; partBytes: number; size: number }>;
type Filter = 'fits' | 'small' | 'all' | 'downloaded' | 'vision' | 'thinking';
type Sort = 'speed' | 'size' | 'name';

function speedNumber(recipe: Recipe): number {
  const v = speedOf(recipe).value;
  return v ? Number(v.split(/[-–]/).pop()) || 0 : 0;
}

export function Models({ recipes, progress, fileState, freeBytes, refresh, setDetail, brand, catalogMeta }: {
  recipes: Recipe[]; progress: Record<string, Progress>; fileState: FileState;
  freeBytes: number | null; refresh: () => void; setDetail: (r: Recipe) => void; brand: { repoUrl: string };
  catalogMeta?: { source: 'live' | 'bundled'; updatedAt: string | null };
}) {
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<Filter | null>(null);
  const [sort, setSort] = useState<Sort>('speed');
  const [budget, setBudget] = useState<GpuBudget | null>(null);
  void brand;

  // This PC's GPU memory decides which recipes fit; until it is known (or when it cannot be read) every recipe shows.
  useEffect(() => {
    if (preview) return;
    invoke<{ gpuMem: string | null; totalMemGB: number | null }>('system')
      .then((info) => setBudget(gpuBudget(info?.gpuMem, info?.totalMemGB)))
      .catch(() => setBudget(null));
  }, []);
  const fitOf = (r: Recipe) => recipeFit(r, budget);
  const filter: Filter = picked ?? (budget ? 'fits' : 'all');
  // A smaller edition (editionOf = the full recipe's id) is for PCs where the full recipe does not fit at its full
  // context; where it does, "Fits this PC" shows only the full one. "All" still lists both.
  const byId = useMemo(() => new Map(recipes.map((r) => [r.id, r])), [recipes]);
  const showsOnThisPc = (r: Recipe) => fitsThisPc(r, (id) => byId.get(id), budget);

  // The small editions that run here, also where "Fits this PC" leaves them out for the full recipe: on a 64 GB PC they
  // leave memory for other apps or a second model.
  const isSmall = (r: Recipe) => !!r.editionOf && !!budget && fitOf(r).status !== 'too-big';

  const isDone = (r: Recipe) => r.files.length > 0 && r.files.every((f) => fileState[f.saveAs]?.present);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = recipes.filter((r) => {
      if (q && !`${r.title} ${r.summary} ${r.id}`.toLowerCase().includes(q)) return false;
      if (filter === 'fits') return showsOnThisPc(r);
      if (filter === 'small') return isSmall(r);
      if (filter === 'downloaded') return isDone(r);
      if (filter === 'vision') return r.copilot.vision;
      if (filter === 'thinking') return isThinking(r);
      return true;
    });
    const size = (r: Recipe) => r.files.reduce((a, f) => a + f.size, 0);
    return [...list].sort((a, b) => sort === 'speed' ? speedNumber(b) - speedNumber(a) : sort === 'size' ? size(a) - size(b) : a.title.localeCompare(b.title));
  }, [recipes, query, filter, sort, fileState, budget, byId]); // isDone and showsOnThisPc read these, listed here

  if (!recipes.length) return (<section><SectionHeader eyebrow={modelsCopy.eyebrow} title={modelsCopy.title} />
    <EmptyState title={modelsCopy.emptyTitle} text={modelsCopy.emptyBody} /></section>);

  const start = async (r: Recipe) => {
    setErrs((x) => ({ ...x, [r.id]: '' }));
    const need = r.files.filter((f) => !fileState[f.saveAs]?.present);
    const bytes = need.reduce((a, f) => a + f.size - (fileState[f.saveAs]?.partBytes ?? 0), 0);
    if (freeBytes !== null && freeBytes < bytes) { setErrs((x) => ({ ...x, [r.id]: modelsCopy.space })); return; }
    if (preview) { setErrs((x) => ({ ...x, [r.id]: modelsCopy.preview })); return; }
    const res = await invoke<{ ok: boolean; error?: string }>('models:download', r.id);
    // Pause and Cancel end the download on purpose: the card shows that state, not an error.
    if (!res.ok && res.error && res.error !== 'paused' && res.error !== 'cancelled') setErrs((x) => ({ ...x, [r.id]: res.error! })); refresh();
  };

  const downloadedCount = recipes.filter(isDone).length;
  const fitsCount = recipes.filter(showsOnThisPc).length;
  const filters: { id: Filter; label: string }[] = [
    ...(budget ? [
      { id: 'fits' as Filter, label: modelsCopy.filterFits(fitsCount) },
      { id: 'small' as Filter, label: modelsCopy.filterSmall(recipes.filter(isSmall).length) },
    ] : []),
    { id: 'all', label: modelsCopy.filterAll(recipes.length) },
    { id: 'downloaded', label: modelsCopy.filterDownloaded(downloadedCount) },
    { id: 'vision', label: modelsCopy.vision },
    { id: 'thinking', label: modelsCopy.filterThinking },
  ];

  return (
    <section className="models-page">
      <SectionHeader eyebrow={modelsCopy.eyebrow} title={modelsCopy.title} desc={modelsCopy.desc(freeBytes === null ? null : fmtGB(freeBytes))} />
      {catalogMeta?.source === 'live' && catalogMeta.updatedAt && <p className="fine muted">{modelsCopy.updated(new Date(catalogMeta.updatedAt).toLocaleDateString())}</p>}

      <div className="toolbar">
        <label className="search-field">
          <Icon name="search" size={15} />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={modelsCopy.searchPlaceholder} aria-label={modelsCopy.searchPlaceholder} />
          {query && <button type="button" className="search-clear" onClick={() => setQuery('')} aria-label={modelsCopy.clear}><Icon name="x" size={13} /></button>}
        </label>
        <div className="segmented" role="tablist" aria-label={modelsCopy.filterLabel}>
          {filters.map((f) => (
            <button key={f.id} type="button" role="tab" aria-selected={filter === f.id} className={filter === f.id ? 'on' : ''} onClick={() => setPicked(f.id)}>
              {filter === f.id && <motion.span layoutId="models-filter" className="seg-active" transition={{ type: 'spring', stiffness: 500, damping: 40 }} />}
              <span className="seg-label">{f.label}</span>
            </button>
          ))}
        </div>
        <label className="sort-field">
          <Icon name="sliders" size={14} />
          <select value={sort} onChange={(e) => setSort(e.target.value as Sort)} aria-label={modelsCopy.sortLabel}>
            <option value="speed">{modelsCopy.sortSpeed}</option>
            <option value="size">{modelsCopy.sortSize}</option>
            <option value="name">{modelsCopy.sortName}</option>
          </select>
        </label>
      </div>

      {shown.length === 0
        ? <EmptyState title={modelsCopy.noMatchTitle} text={modelsCopy.noMatchBody} />
        : (
          <motion.div layout className="model-grid">
            <AnimatePresence mode="popLayout">
              {shown.map((r, i) => {
                const done = isDone(r);
                const total = r.files.reduce((a, f) => a + f.size, 0);
                const got = r.files.reduce((a, f) => a + (fileState[f.saveAs]?.present ? f.size : Math.max(fileState[f.saveAs]?.partBytes ?? 0, progress[`${r.id}:${f.saveAs}`]?.received ?? 0)), 0);
                const pct = total ? Math.min(100, (got / total) * 100) : 0;
                const live = r.files.map((f) => progress[`${r.id}:${f.saveAs}`]).find((p) => p && (p.state === 'downloading' || p.state === 'verifying'));
                const [ga, gb] = familyGradient(r);
                const speed = speedOf(r);
                const fit = fitOf(r);
                return (
                  <motion.article key={r.id} layout className={`mcard${done ? ' is-done' : ''}`} {...stagger(i)} exit={{ opacity: 0, scale: 0.98 }} whileHover={{ y: -2 }}>
                    <header className="mcard-head">
                      <span className="mtile" style={{ background: `linear-gradient(140deg, ${ga}, ${gb})` }} aria-hidden="true">{monogramOf(r)}</span>
                      <div className="mcard-title">
                        <h3>{r.title}</h3>
                        <div className="tags">{tagsOf(r).map((t) => <span key={t} className={`tag${t === 'Vision' ? ' tag-info' : ''}`}>{t === 'Vision' && <Icon name="eye" size={11} />}{t}</span>)}</div>
                      </div>
                      {done && <span className="mcard-ready" title={modelsCopy.downloaded}><Icon name="circleCheck" size={16} /></span>}
                    </header>

                    <p className="mcard-summary">{r.summary}</p>

                    {budget && fit.status !== 'unknown' && (
                      <p className={`fit-chip fit-${fit.status}`} title={modelsCopy.fitTitle(fit.needGB, budget.budgetGB)}>
                        <Icon name={fit.status === 'too-big' ? 'x' : 'checkmark'} size={12} strokeWidth={2.5} />
                        {fit.status === 'full' ? modelsCopy.fitFull(Math.round(fit.context / 1024))
                          : fit.status === 'reduced' ? modelsCopy.fitReduced(Math.round(fit.context / 1024))
                            : modelsCopy.fitTooBig}
                      </p>
                    )}

                    {speed.value
                      ? <div className="metric"><span className="metric-value">{speed.value}</span><span className="metric-unit">tok/s</span><span className="metric-label">{speed.label}</span></div>
                      : speed.label && <div className="metric"><span className="metric-label">{speed.label}</span></div>}

                    <dl className="specs">
                      <div><dt>{modelsCopy.specDownload}</dt><dd>{fmtGB(total)}</dd></div>
                      <div><dt>{modelsCopy.specMemory}</dt><dd>{(fit.status === 'full' || fit.status === 'reduced') && fit.needGB !== null ? fit.needGB : r.memoryGB} GB</dd></div>
                      <div><dt>{modelsCopy.specContext}</dt><dd>{Math.round((fit.status === 'reduced' ? Math.min(r.copilot.maxPromptTokens, fit.context - 8192) : r.copilot.maxPromptTokens) / 1024)}K</dd></div>
                    </dl>

                    {!done && pct > 0 && (
                      <div className="mprogress" aria-label={modelsCopy.progress(Math.round(pct))}>
                        <div className="mprogress-bar"><motion.span initial={false} animate={{ width: `${pct}%` }} transition={{ duration: 0.4 }} /></div>
                        <span className="fine muted">{live ? `${fmtSpeed(live.bytesPerSec)} · ${fmtEta(live.etaSec)}` : modelsCopy.progress(Math.round(pct))}</span>
                      </div>
                    )}
                    {errs[r.id] && <p className="mcard-err">{errs[r.id]}</p>}

                    <footer className="mcard-actions">
                      {done
                        ? <span className="state-label ok"><Icon name="checkmark" size={14} strokeWidth={2.5} />{modelsCopy.downloaded}</span>
                        : live
                          ? <>
                              <Button size="sm" onClick={() => r.files.forEach((f) => invoke('models:pause', r.id, f.saveAs))}><Icon name="pause" size={14} />{modelsCopy.pause}</Button>
                              <Button size="sm" variant="ghost" onClick={() => r.files.forEach((f) => invoke('models:cancel', r.id, f.saveAs))}>{modelsCopy.cancel}</Button>
                            </>
                          : <Button size="sm" variant="primary" onClick={() => start(r)}><Icon name="download" size={14} />{pct > 0 ? modelsCopy.resume : modelsCopy.download}</Button>}
                      <span className="grow" />
                      {done && <Button size="sm" variant="ghost" className="icon-only" onClick={async () => { await invoke('models:delete', r.id); refresh(); }} aria-label={`${modelsCopy.delete} ${r.title}`} title={modelsCopy.delete}><Icon name="trash" size={14} /></Button>}
                      <Button size="sm" variant="ghost" onClick={() => setDetail(r)}>{modelsCopy.details}<Icon name="chevron" size={14} /></Button>
                    </footer>
                  </motion.article>
                );
              })}
            </AnimatePresence>
          </motion.div>
        )}
    </section>
  );
}
