// The "Start with Windows" shortcut runs scripts\Start-At-SignIn.ps1, which reads the engine, models folder and
// port that Install-Startup.ps1 saved in config\sign-in.json: the app passes those to scripts only while it runs.
// Shortcuts made by 1.0.4 and earlier ran Start-Local-Models.ps1 with none of them, looked for the engine in the
// app's script folder and never started the router. The app rewrites the shortcut at each start and whenever one of
// these settings changes, so old shortcuts are fixed and a moved engine is followed.

export interface SignInValues { engineDir: string; modelsDir: string; routerPort: number }

/** True when a setting the sign-in start depends on changed. */
export function signInValuesChanged(before: SignInValues, after: SignInValues): boolean {
  return before.engineDir !== after.engineDir || before.modelsDir !== after.modelsDir || before.routerPort !== after.routerPort;
}

export interface SignInResult { at: string; ok: boolean; detail: string }

/** logs\sign-in.json as Start-At-SignIn.ps1 writes it; null when missing or not that shape. */
export function parseSignInResult(text: string | null): SignInResult | null {
  if (!text) return null;
  try {
    const value = JSON.parse((text.charCodeAt(0) === 0xfeff ? text.slice(1) : text)) as Record<string, unknown>;
    if (typeof value.at !== 'string' || Number.isNaN(Date.parse(value.at)) || typeof value.ok !== 'boolean') return null;
    return { at: value.at, ok: value.ok, detail: typeof value.detail === 'string' ? value.detail.slice(0, 400) : '' };
  } catch {
    return null;
  }
}
