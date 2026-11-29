export type Page = 'welcome' | 'home' | 'check' | 'essentials' | 'engine' | 'models' | 'copilot' | 'build' | 'bench' | 'voice' | 'chat' | 'docs' | 'settings' | 'library' | 'copilot-center' | 'palette' | 'tour' | 'monitor' | 'doctor';
export type RunFn = (label: string, fn: () => Promise<unknown>) => Promise<void>;
