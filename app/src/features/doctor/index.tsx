import { Doctor } from './Doctor';
import { doctorCopy } from './copy';
import { useShell } from '../shell';
import type { FeatureModule } from '../types';

export function DoctorFeature() {
  const shell = useShell();
  return <Doctor recipes={shell.recipes} />;
}

export const feature: FeatureModule = {
  id: 'doctor',
  title: doctorCopy.title,
  icon: 'stethoscope',
  group: 'system',
  component: DoctorFeature,
  order: 30,
};
