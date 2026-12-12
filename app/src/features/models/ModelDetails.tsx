import { motion } from 'framer-motion';
import type { Brand, Progress, Recipe } from '../../bridge';
import { invoke } from '../../bridge';
import { fmtGB } from '../../lib/format';
import { familyGradient, monogramOf, recipePagePath, recipePageUrl, speedOf, tagsOf } from '../../lib/models';
import { externalOpenAllowed } from '../../../electron/linkPolicy';
import { modelsCopy } from '../../copy/models';
import { ModelSettings } from './ModelSettings';
import { DeployPanel } from './DeployPanel';
import { deployCopy } from '../../copy/deploy';
import { Icon } from '../../components/Icon';
import { stagger } from '../../theme/motion';

/** What the card needs to deploy: the catalog, what is on this PC, and where progress shows. */
export interface DeployWiring {
  recipes: Recipe[];
  downloaded: Recipe[];
  onStarted: () => void;
  openBuild: () => void;
}

export function ModelDetails({ recipe, fileState, brand, progress = {}, deploy }: {
  recipe: Recipe; fileState: Record<string, { present: boolean; partBytes: number; size: number }>; brand: Brand;
  progress?: Record<string, Progress>;
  deploy?: DeployWiring;
}) {
  const url = recipePageUrl(recipe, brand.repoUrl);
  const total = recipe.files.reduce((a, f) => a + f.size, 0);
  const [ga, gb] = familyGradient(recipe);
  const speed = speedOf(recipe);
  const ready = recipe.files.length > 0 && recipe.files.every((f) => fileState[f.saveAs]?.present);
  const specs: { label: string; value: string }[] = [
    { label: modelsCopy.specDownload, value: fmtGB(total) },
    { label: modelsCopy.specMemory, value: `${recipe.memoryGB} GB` },
    { label: modelsCopy.specContext, value: `${Math.round(recipe.copilot.maxPromptTokens / 1024)}K tokens` },
    { label: modelsCopy.specVision, value: recipe.copilot.vision ? modelsCopy.yes : modelsCopy.no },
  ];

  return (
    <div className="details">
      <motion.div className="details-hero" {...stagger(0)}>
        <span className="mtile lg" style={{ background: `linear-gradient(140deg, ${ga}, ${gb})` }} aria-hidden="true">{monogramOf(recipe)}</span>
        <div>
          <div className="tags">{tagsOf(recipe).map((t) => <span key={t} className={`tag${t === 'Vision' ? ' tag-info' : ''}`}>{t}</span>)}
            <span className={`tag ${ready ? 'tag-ok' : ''}`}>{ready ? modelsCopy.downloaded : modelsCopy.notDownloaded}</span></div>
          <p className="details-summary">{recipe.summary}</p>
        </div>
      </motion.div>

      {speed.value && (
        <motion.div className="details-metric" {...stagger(1)}>
          <span className="metric-value xl">{speed.value}</span><span className="metric-unit">tok/s</span>
          <span className="metric-label">{speed.label} · {modelsCopy.measured}</span>
        </motion.div>
      )}

      <motion.dl className="details-specs" {...stagger(2)}>
        {specs.map((s) => <div key={s.label}><dt>{s.label}</dt><dd>{s.value}</dd></div>)}
      </motion.dl>

      {deploy && (
        <motion.section className="details-block" {...stagger(3)}>
          <h4>{deployCopy.title}</h4>
          <DeployPanel recipe={recipe} recipes={deploy.recipes} downloaded={deploy.downloaded} onStarted={deploy.onStarted} openBuild={deploy.openBuild} />
        </motion.section>
      )}

      <motion.section className="details-block" {...stagger(4)}>
        <h4>{modelsCopy.inCopilot}</h4>
        <p className="details-copilot"><Icon name="copilot" size={15} /><span>{recipe.copilot.name}</span><code>{recipe.id}</code></p>
      </motion.section>

      <motion.section className="details-block" {...stagger(5)}>
        <h4>{modelsCopy.files}</h4>
        <ul className="file-list">
          {recipe.files.map((f) => {
            const st = fileState[f.saveAs];
            const live = progress[`${recipe.id}:${f.saveAs}`];
            const got = st?.present ? f.size : Math.max(st?.partBytes ?? 0, live?.received ?? 0);
            const pct = f.size ? Math.min(100, (got / f.size) * 100) : 0;
            return (
              <li key={f.saveAs}>
                <Icon name={st?.present ? 'circleCheck' : 'file'} size={15} className={st?.present ? 'ok-icon' : ''} />
                <div className="file-main">
                  <span className="file-name">{f.saveAs}</span>
                  {!st?.present && pct > 0 && <span className="file-bar"><span style={{ width: `${pct}%` }} /></span>}
                </div>
                <span className="file-size">{fmtGB(f.size)}</span>
              </li>
            );
          })}
        </ul>
      </motion.section>

      <motion.section className="details-block" {...stagger(6)}>
        <h4>{modelsCopy.recipe}</h4>
        {url
          ? <button type="button" className="ext-link" onClick={() => {
              if (!externalOpenAllowed(url)) return;
              if (!window.confirm('Open this page in your browser?')) return;
              void invoke('shell:openExternal', url).catch(() => undefined);
            }}>{recipePagePath(recipe)}<Icon name="arrowUpRight" size={14} /></button>
          : <p className="muted">{modelsCopy.recipeLocal(recipePagePath(recipe))}</p>}
      </motion.section>

      {ready && <ModelSettings recipe={recipe} />}
    </div>
  );
}
