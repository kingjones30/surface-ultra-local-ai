import { createContext, useContext, type ReactNode } from 'react';
import type { Brand, CatalogMeta, Progress, Recipe, Settings } from '../bridge';
import type { Page, RunFn } from '../types';

export interface ShellValue {
  brand: Brand;
  settings: Settings;
  setSettings: (settings: Settings) => void;
  run: RunFn;
  busy: string;
  page: Page;
  /** Imported recipes whose files are on disk. Home chat can offer them beside catalog recipes. */
  customRecipes: Recipe[];
  go: (page: Page) => void;
  openGuide: () => void;
  onChecked: () => void;
  recipes: Recipe[];
  downloaded: Recipe[];
  progress: Record<string, Progress>;
  fileState: Record<string, { present: boolean; partBytes: number; size: number }>;
  freeBytes: number | null;
  refreshFiles: () => Promise<void>;
  /** Re-reads the setup state (essentials, engine, catalog) without a page change. */
  refreshSetup: () => Promise<void>;
  setDetail: (recipe: Recipe | null) => void;
  catalogMeta: CatalogMeta;
  markCopilotConnected: () => void;
  /** Real per-step setup state (lib/setupState), for the setup wizard and the sidebar. */
  stepDone: Record<Page, boolean>;
}

const ShellContext = createContext<ShellValue | null>(null);

export function ShellProvider({ value, children }: { value: ShellValue; children: ReactNode }) {
  return <ShellContext.Provider value={value}>{children}</ShellContext.Provider>;
}

export function useShell(): ShellValue {
  const value = useContext(ShellContext);
  if (!value) throw new Error('useShell must be used inside ShellProvider');
  return value;
}
