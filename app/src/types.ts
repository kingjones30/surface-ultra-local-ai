export type Page = 'welcome' | 'home' | 'check' | 'essentials' | 'engine' | 'models' | 'copilot' | 'build' | 'voice' | 'chat' | 'settings';
export type RunFn = (label: string, fn: () => Promise<unknown>) => Promise<void>;
