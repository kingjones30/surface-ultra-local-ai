import type { IpcMain } from 'electron';
import type { Host } from '../../host';
import { SUPERTONIC_MODEL } from './speechModel';
import { fetchVoices } from './voices';

export const prefixes = ['voice', 'npu', 'services'] as const;

export function register(ipc: IpcMain, ctx: Host) {
  ipc.handle('npu:state', () => ctx.npuState());
  ipc.handle('npu:pickZip', () => ctx.npuPickZip());
  ipc.handle('npu:openTensorRt', () => ctx.npuOpenTensorRt());
  ipc.handle('npu:startupStatus', () => ctx.npuStartupStatus());
  ipc.handle('npu:setStartup', (_event, on: boolean) => ctx.npuSetStartup(on));
  ipc.handle('services:health', () => ctx.servicesHealth());
  ipc.handle('services:speech', (_event, input: string, voice?: string, model?: string) => ctx.servicesSpeech(input, voice, model || SUPERTONIC_MODEL));
  ipc.handle('services:transcribe', (_event, audioBase64: string, filename?: string) => ctx.servicesTranscribe(audioBase64, filename));
  ipc.handle('services:rerank', (_event, query: string, documents: string[]) => ctx.servicesRerank(query, documents));
  ipc.handle('services:voices', async () => {
    const health = await ctx.servicesHealth();
    if (!health.running || !health.servicesPort) return { ok: false, error: health.error || 'The services are not running.' };
    try {
      const listed = await fetchVoices(health.servicesPort);
      return { ok: true, ...listed };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  });
}
