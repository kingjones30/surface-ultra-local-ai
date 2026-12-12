import type { IpcMain } from 'electron';
import { registerBuild } from '../../buildRun';
import type { Host } from '../../host';

export const prefixes = ['build'] as const;

export function register(_ipc: IpcMain, ctx: Host) {
  registerBuild({
    repoRoot: () => ctx.repoRoot(),
    builderReady: () => ctx.builderReady(),
    settings: () => {
      const saved = ctx.loadSettings();
      const services = ctx.servicePaths();
      return {
        modelsDir: saved.modelsDir,
        routerPort: saved.routerPort,
        engineDir: saved.engineDir,
        servicesDir: services.servicesDir,
        servicesPort: services.servicesPort,
      };
    },
    recipeIds: () => ctx.recipeIds(),
    ensureEngine: () => ctx.engineEnsure(),
    smartAppControl: () => ctx.engineSmartAppControl(),
    send: (channel, payload) => ctx.send(channel, payload),
    log: (line) => ctx.log(line),
  });
}
