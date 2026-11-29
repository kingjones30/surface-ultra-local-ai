import type { IpcMain } from 'electron';
import type { Host } from '../host';
import { guardedResult } from '../ipcGuard';
import { FEATURE_IDS } from './ids';
import * as welcome from './welcome';
import * as check from './check';
import * as essentials from './essentials';
import * as engine from './engine';
import * as models from './models';
import * as copilot from './copilot';
import * as build from './build';
import * as voice from './voice';
import * as docs from './docs';
import * as home from './home';
import * as chat from './chat';
import * as settings from './settings';
import * as script from './script';
import * as shell from './shell';
import * as library from './library';
import * as copilotCenter from './copilot-center';
import * as palette from './palette';
import * as tour from './tour';
import * as monitor from './monitor';
import * as bench from './bench';
import * as doctor from './doctor';
import * as local from './local';

const modules = [
  welcome, check, essentials, engine, models, copilot, build, voice, docs, home, chat,
  settings, script, shell, library, copilotCenter, palette, tour, monitor, bench, doctor, local,
];

export function registerAll(ipc: IpcMain, ctx: Host) {
  const original = ipc.handle.bind(ipc);
  ipc.handle = ((channel: string, listener: (event: unknown, ...args: unknown[]) => unknown) => original(channel, (event, ...args) => guardedResult(() => listener(event, ...args)))) as IpcMain['handle'];
  const covered = new Set<string>();
  for (const mod of modules) {
    for (const id of mod.prefixes) {
      if (covered.has(id)) throw new Error(`Feature prefix ${id} is registered twice`);
      covered.add(id);
    }
    mod.register(ipc, ctx);
  }
  for (const id of FEATURE_IDS) {
    if (!covered.has(id)) throw new Error(`Feature prefix ${id} has no register()`);
  }
  for (const id of covered) {
    if (!(FEATURE_IDS as readonly string[]).includes(id)) throw new Error(`Registered prefix ${id} is not in the allowlist`);
  }
}
