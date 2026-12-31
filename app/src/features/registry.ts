import type { ReactElement } from 'react';
import { feature as welcome } from './welcome';
import { feature as check } from './check';
import { feature as essentials } from './essentials';
import { feature as engine } from './engine';
import { feature as home } from './home';
import { feature as chat } from './chat';
import { feature as models } from './models';
import { feature as copilot } from './copilot';
import { feature as voice } from './voice';
import { feature as docs } from './docs';
import { feature as build } from './build';
import { feature as bench } from './bench';
import { feature as copilotCenter } from './copilot-center';
import { feature as settings } from './settings';
import { feature as library } from './library';
import { feature as monitor } from './monitor';
import { feature as dashboard } from './dashboard';
import { feature as doctor } from './doctor';
import { feature as palette } from './palette';
import { feature as tour } from './tour';
import { feature as hermes } from './hermes';
import { feature as routing } from './routing';
import type { FeatureGroup, FeatureModule } from './types';

export const features: FeatureModule[] = [
  welcome, check, essentials, engine, home, chat, models, copilot, voice, docs,
  build, bench, copilotCenter, settings, library, monitor, doctor, palette, tour, dashboard, hermes, routing,
];

/** Sidebar order. `setup` is drawn as its own collapsible section with progress, the rest as plain groups. */
export const featureGroups: FeatureGroup[] = ['workspace', 'build', 'system'];
export const setupGroup: FeatureGroup = 'setup';

export function featuresIn(group: FeatureGroup): FeatureModule[] {
  return features.filter((feature) => feature.nav !== false && feature.group === group).sort((a, b) => a.order - b.order);
}

/** Global overlays registered by features. The shell renders this list; it had no overlay hook before. */
export function featureOverlays(): { id: string; Overlay: () => ReactElement | null }[] {
  return features.flatMap((feature) => (feature.overlay ? [{ id: feature.id, Overlay: feature.overlay }] : []));
}
