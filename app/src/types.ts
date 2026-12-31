export type Page = 'welcome' | 'home' | 'check' | 'essentials' | 'engine' | 'models' | 'copilot' | 'build' | 'bench' | 'voice' | 'chat' | 'docs' | 'settings' | 'library' | 'copilot-center' | 'palette' | 'tour' | 'monitor' | 'doctor' | 'dashboard' | 'hermes' | 'routing';
/**
 * Runs one action and shows it as busy in the title bar. The Logs drawer opens only with `{ log: true }`, for a
 * script whose log is its only progress; every other action shows its own progress on its page.
 */
export type RunFn = (label: string, fn: () => Promise<unknown>, options?: { log?: boolean }) => Promise<void>;
