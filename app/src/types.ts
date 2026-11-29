export type Page = 'welcome' | 'home' | 'check' | 'essentials' | 'engine' | 'models' | 'copilot' | 'voice' | 'settings';
export type RunFn = (label: string, fn: () => Promise<unknown>) => Promise<void>;
