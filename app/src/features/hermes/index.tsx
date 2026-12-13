import { useCallback, useEffect, useRef } from 'react';
import { bridge, invoke, preview } from '../../bridge';
import { navCopy } from '../../copy/nav';
import { HERMES_SCRIPT, downloadedKey, hermesNeedsRepublish, readKeepHermesUpdated, readPublishedFor, savePublishedFor } from '../../lib/hermes';
import { useShell } from '../shell';
import type { FeatureModule } from '../types';
import { Hermes } from './Hermes';

export function HermesFeature() {
  const shell = useShell();
  return <Hermes recipes={shell.recipes} downloaded={shell.downloaded} run={shell.run} />;
}

/**
 * With "Keep Hermes up to date" on, publishes again whenever the downloaded models change, until Hermes' list matches
 * what is on disk. A run that fails (Hermes refused, or a publish from the page was already running) waits for the
 * next change.
 */
export function HermesKeeper() {
  const { downloaded } = useShell();
  const key = downloadedKey(downloaded.map((recipe) => recipe.id));
  const latest = useRef(key);
  latest.current = key;
  const running = useRef(false);

  const sync = useCallback(async () => {
    if (running.current) return;
    while (hermesNeedsRepublish(readKeepHermesUpdated(), readPublishedFor(), latest.current)) {
      const target = latest.current;
      running.current = true;
      const code = await invoke<number>('script:run', HERMES_SCRIPT, []).catch(() => 1);
      running.current = false;
      if (code !== 0) return;
      savePublishedFor(target);
    }
  }, []);

  useEffect(() => {
    if (preview || !bridge) return;
    void sync();
  }, [key, sync]);
  return null;
}

export const feature: FeatureModule = {
  id: 'hermes',
  title: navCopy.hermes,
  icon: 'hermes',
  group: 'build',
  component: HermesFeature,
  order: 35,
  overlay: HermesKeeper,
};
