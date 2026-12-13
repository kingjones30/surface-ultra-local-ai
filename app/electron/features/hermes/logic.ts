import * as fs from 'fs';
import { findOnPath } from '../../childProcess';

/** The provider key scripts\Add-Hermes-Provider.ps1 writes: `providers.super-ultra` in Hermes' config.yaml. */
export const HERMES_PROVIDER_KEY = 'super-ultra';
/** How Hermes names a configured provider in `model.provider`. */
export const HERMES_PROVIDER_REF = `custom:${HERMES_PROVIDER_KEY}`;
/**
 * Hermes Agent's app id from its Microsoft Store package (NousResearchInc.HermesAgent). The part after the underscore
 * comes from the publisher's signing certificate, so it is the same on every PC.
 */
export const HERMES_APP_ID = 'NousResearchInc.HermesAgent_sznbd6dv1j3v4!HermesBundled';

export interface HermesProvider { baseUrl: string | null; defaultModel: string | null; models: string[] }
export interface HermesDefault { provider: string | null; model: string | null }

const MODEL_ID = /^[A-Za-z0-9][\w.-]{0,79}$/;

/** A YAML scalar as Hermes prints it: plain, 'single' or "double" quoted. */
function scalar(raw: string): string {
  const text = raw.trim();
  if (text.length >= 2 && ((text.startsWith("'") && text.endsWith("'")) || (text.startsWith('"') && text.endsWith('"')))) {
    return text.slice(1, -1).replace(/''/g, "'");
  }
  return text;
}

/**
 * Reads what `hermes config get providers.super-ultra` prints: the provider mapping as block YAML, with one
 * `  <model id>:` line per model under `models:`. Null when the text is not that shape.
 */
export function parseHermesProvider(text: string): HermesProvider | null {
  const out: HermesProvider = { baseUrl: null, defaultModel: null, models: [] };
  let inModels = false;
  let sawKey = false;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    const top = /^([A-Za-z_][\w-]*):(?:\s+(.*))?$/.exec(line);
    if (top) {
      sawKey = true;
      inModels = top[1] === 'models' && !top[2];
      if (top[1] === 'base_url' && top[2]) out.baseUrl = scalar(top[2]);
      if (top[1] === 'default_model' && top[2]) out.defaultModel = scalar(top[2]);
      continue;
    }
    if (!inModels) continue;
    const model = /^ {2}(\S[^:]*):\s*(\{.*\})?$/.exec(line);
    if (model) {
      const id = scalar(model[1]);
      if (MODEL_ID.test(id) && !out.models.includes(id)) out.models.push(id);
    }
  }
  return sawKey ? out : null;
}

/** Reads what `hermes config get model` prints (`provider: ...` and `default: ...` lines). */
export function parseHermesDefault(text: string): HermesDefault {
  const out: HermesDefault = { provider: null, model: null };
  for (const line of text.split(/\r?\n/)) {
    const m = /^(provider|default|model):\s+(.+)$/.exec(line);
    if (!m) continue;
    const value = scalar(m[2]);
    if (!value) continue;
    if (m[1] === 'provider') out.provider = value;
    else if (out.model === null || m[1] === 'default') out.model = value;
  }
  return out;
}

/** Hermes said the key is not in its config (`hermes config get` exits 1 with this text). */
export function hermesKeyNotSet(text: string): boolean {
  return /Config key not set/i.test(text);
}

/**
 * The Hermes CLI on PATH. The Store app installs `hermes.exe` as an app execution alias in
 * %LOCALAPPDATA%\Microsoft\WindowsApps: a reparse point that stat() cannot open, so lstat() decides.
 */
export function findHermes(env: Record<string, string | undefined> = process.env): string | null {
  return findOnPath('hermes', {
    env,
    exists: (file) => {
      try {
        const st = fs.lstatSync(file);
        return st.isFile() || st.isSymbolicLink();
      } catch {
        return false;
      }
    },
  });
}

/** Whether Hermes' provider points at this router's port (a changed router port needs a new publish). */
export function providerMatchesRouter(provider: HermesProvider | null, port: number): boolean {
  if (!provider?.baseUrl) return false;
  try {
    const url = new URL(provider.baseUrl);
    return url.protocol === 'http:' && Number(url.port) === port && url.pathname.replace(/\/+$/, '') === '/v1';
  } catch {
    return false;
  }
}
