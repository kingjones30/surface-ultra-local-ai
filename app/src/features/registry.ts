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
import { feature as settings } from './settings';
import { feature as monitor } from './monitor';
import { feature as doctor } from './doctor';
import type { FeatureGroup, FeatureModule } from './types';

export const features: FeatureModule[] = [
  welcome, check, essentials, engine, home, chat, models, copilot, voice, docs, build, bench, settings, monitor, doctor,
];

export const featureGroups: FeatureGroup[] = ['start', 'use', 'build', 'manage'];

export function featuresIn(group: FeatureGroup): FeatureModule[] {
  return features.filter((feature) => feature.group === group).sort((a, b) => a.order - b.order);
}
