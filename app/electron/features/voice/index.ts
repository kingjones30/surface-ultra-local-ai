import type { IpcMain } from 'electron';
import type { Host } from '../../host';

export const prefixes = ['voice', 'npu', 'services'] as const;

export function register(ipc: IpcMain, ctx: Host) {
  ipc.handle('npu:state', () => ctx.npuState());
  ipc.handle('npu:pickZip', () => ctx.npuPickZip());
  ipc.handle('npu:openTensorRt', () => ctx.npuOpenTensorRt());
  ipc.handle('npu:startupStatus', () => ctx.npuStartupStatus());
  ipc.handle('npu:setStartup', (_event, on: boolean) => ctx.npuSetStartup(on));
  ipc.handle('services:health', () => ctx.servicesHealth());
  ipc.handle('services:speech', (_event, input: string, voice?: string) => ctx.servicesSpeech(input, voice));
  ipc.handle('services:transcribe', (_event, audioBase64: string, filename?: string) => ctx.servicesTranscribe(audioBase64, filename));
  ipc.handle('services:rerank', (_event, query: string, documents: string[]) => ctx.servicesRerank(query, documents));
}
