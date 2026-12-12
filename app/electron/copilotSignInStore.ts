// The Build with Copilot sign-in, encrypted for this Windows user (DPAPI, through Electron safeStorage) in the app's
// data folder. The token is never logged and never shown again after it is saved.
import { app, safeStorage } from 'electron';
import * as fs from 'fs';
import * as path from 'path';

export interface SignIn { token: string; login: string }

function file(): string {
  return path.join(app.getPath('userData'), 'copilot-signin.bin');
}

export function loadSignIn(): SignIn | null {
  try {
    if (!safeStorage.isEncryptionAvailable()) return null;
    const value = JSON.parse(safeStorage.decryptString(fs.readFileSync(file()))) as Partial<SignIn>;
    if (typeof value.token !== 'string' || !value.token || typeof value.login !== 'string') return null;
    return { token: value.token, login: value.login };
  } catch {
    return null;
  }
}

export function saveSignIn(value: SignIn): { ok: true } | { ok: false; error: string } {
  if (!safeStorage.isEncryptionAvailable()) return { ok: false, error: 'Windows could not encrypt the sign-in for this user, so it was not saved.' };
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), safeStorage.encryptString(JSON.stringify(value)), { mode: 0o600 });
  return { ok: true };
}

export function clearSignIn(): void {
  fs.rmSync(file(), { force: true });
}
