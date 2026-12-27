// The "Start with Windows" shortcut runs scripts\Start-At-SignIn.ps1, which reads the engine, models folder and
// port that Install-Startup.ps1 saved in config\sign-in.json: the app passes those to scripts only while it runs.
// Shortcuts made by 1.0.4 and earlier ran Start-Local-Models.ps1 with none of them, looked for the engine in the
// app's script folder and never started the router. The app rewrites the shortcut at each start and whenever one of
// these settings changes, so old shortcuts are fixed and a moved engine is followed.

import fs from 'node:fs';
import path from 'node:path';

/** The Startup-folder shortcuts. Install-Startup.ps1 writes the router's, the app writes the services'. */
export const ROUTER_LINK = 'Super Ultra Model Router.lnk';
export const SERVICES_LINK = 'Super Ultra AI Services.lnk';
/** Names used up to 1.0.10. Left in place, each would start its server a second time at sign-in. */
const OLD_LINKS: ReadonlyArray<readonly [string, string]> = [
  ['Surface Ultra Local Models Router.lnk', ROUTER_LINK],
  ['Surface Ultra AI Services.lnk', SERVICES_LINK],
];

/** Gives shortcuts made by an earlier version their current names, so "Start with Windows" stays on. Runs before every
 * look at a shortcut: one that could not be renamed yet must not show as off while it still starts a server. */
export function renameOldStartupLinks(folder: string): void {
  for (const [from, to] of OLD_LINKS) {
    const old = path.join(folder, from);
    const now = path.join(folder, to);
    try {
      if (!fs.existsSync(old)) continue;
      if (fs.existsSync(now)) fs.unlinkSync(old); else fs.renameSync(old, now);
    } catch { /* locked or read-only: the next look tries again */ }
  }
}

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
