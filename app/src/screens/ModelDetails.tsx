import type { Brand, Recipe } from '../bridge';
import { fmtGB } from '../lib/format';
import { recipePagePath, recipePageUrl } from '../lib/models';
import { Chip } from '../components/Card';
import { Icon } from '../components/Icon';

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
        <Chip><Icon name="memory" size={13} />About {recipe.memoryGB} GB when loaded</Chip>
        <Chip><Icon name="disk" size={13} />{fmtGB(total)} to download</Chip>
        {recipe.copilot.vision && <Chip><Icon name="eye" size={13} />Vision</Chip>}
      </div>
      <h4>Files</h4>
      <ul className="file-list">
        {recipe.files.map((f) => (
          <li key={f.saveAs}><Icon name="file" size={15} /><span>{f.saveAs} — {fmtGB(f.size)}{fileState[f.saveAs]?.present ? ' · downloaded' : ''}</span></li>
        ))}
      </ul>
      <h4>Recipe page</h4>
      {url
        ? <a className="ext-link" href={url} target="_blank" rel="noreferrer">{recipePagePath(recipe)}<Icon name="external" size={14} /></a>
        : <p className="muted">{recipePagePath(recipe)} — in this project&apos;s docs folder.</p>}
    </div>
  );
}
