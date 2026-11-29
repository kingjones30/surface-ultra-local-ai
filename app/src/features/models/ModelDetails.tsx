import type { Brand, Recipe } from '../../bridge';
import { fmtGB } from '../../lib/format';
import { recipePagePath, recipePageUrl } from '../../lib/models';
import { modelsCopy } from '../../copy/models';
import { Chip } from '../../components/Card';
import { Icon } from '../../components/Icon';

export function ModelDetails({ recipe, fileState, brand }: {
  recipe: Recipe; fileState: Record<string, { present: boolean; partBytes: number; size: number }>; brand: Brand;
}) {
  const url = recipePageUrl(recipe, brand.repoUrl);
  const total = recipe.files.reduce((a, f) => a + f.size, 0);
  return (
    <div className="details">
      <p>{recipe.summary}</p>
      {recipe.highlight && <span className="highlight-pill"><Icon name="gauge" size={14} />{recipe.highlight}</span>}
      <div className="chip-row">
        <Chip><Icon name="memory" size={13} />{modelsCopy.memory(recipe.memoryGB)}</Chip>
        <Chip><Icon name="disk" size={13} />{modelsCopy.downloadSize(fmtGB(total))}</Chip>
        {recipe.copilot.vision && <Chip><Icon name="eye" size={13} />{modelsCopy.vision}</Chip>}
      </div>
      <h4>{modelsCopy.files}</h4>
      <ul className="file-list">
        {recipe.files.map((f) => (
          <li key={f.saveAs}><Icon name="file" size={15} /><span>{f.saveAs} — {fmtGB(f.size)}{fileState[f.saveAs]?.present ? ` · ${modelsCopy.fileReady}` : ''}</span></li>
        ))}
      </ul>
      <h4>{modelsCopy.recipe}</h4>
      {url
        ? <a className="ext-link" href={url} target="_blank" rel="noreferrer">{recipePagePath(recipe)}<Icon name="external" size={14} /></a>
        : <p className="muted">{modelsCopy.recipeLocal(recipePagePath(recipe))}</p>}
    </div>
  );
}
