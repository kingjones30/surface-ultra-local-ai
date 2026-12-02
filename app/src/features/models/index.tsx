import { navCopy } from '../../copy/nav';
import { Models } from './Models';
import { useShell } from '../shell';
import type { FeatureModule } from '../types';

export function ModelsFeature() {
  const shell = useShell();
  return (
    <Models
      recipes={shell.recipes}
      progress={shell.progress}
      fileState={shell.fileState}
      freeBytes={shell.freeBytes}
      refresh={shell.refreshFiles}
      setDetail={shell.setDetail}
      brand={shell.brand}
      catalogMeta={shell.catalogMeta}
    />
  );
}

export const feature: FeatureModule = {
  id: 'models',
  title: navCopy.models,
  icon: 'models',
  group: 'workspace',
  component: ModelsFeature,
  order: 20,
};
