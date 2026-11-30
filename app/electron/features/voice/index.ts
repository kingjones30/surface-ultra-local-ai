import type { IpcMain } from 'electron';
import type { Host } from '../../host';
import { SUPERTONIC_MODEL } from './speechModel';
import { fetchVoices } from './voices';

export const prefixes = ['voice', 'npu', 'services'] as const;

const VOICE_RE = /^[\w .-]{1,64}$/;
const WAV_RE = /^[\w.-]+\.wav$/i;

function speechArgs(input: unknown, voice: unknown, model: unknown): { input: string; voice?: string } | { error: string } {
  if (typeof input !== 'string' || input.length < 1 || input.length > 8000) return { error: 'That speech request was not valid.' };
  if (voice != null && voice !== '' && (typeof voice !== 'string' || !VOICE_RE.test(voice))) return { error: 'That voice was not valid.' };
  if (model != null && model !== '' && model !== SUPERTONIC_MODEL) return { error: 'That speech model is not available.' };
  return { input, voice: typeof voice === 'string' && voice ? voice : undefined };
}

function transcribeArgs(audio: unknown, filename: unknown): { audio: string; filename: string } | { error: string } {
  if (typeof audio !== 'string' || audio.length < 1 || audio.length > 30_000_000 || !/^[A-Za-z0-9+/=\r\n]+$/.test(audio)) {
    return { error: 'That recording was not valid.' };
  }
  const name = filename == null || filename === '' ? 'recording.wav' : filename;
  if (typeof name !== 'string' || name.length > 80 || !WAV_RE.test(name)) return { error: 'That recording name was not valid.' };
  return { audio, filename: name };
}

export function register(ipc: IpcMain, ctx: Host) {
  ipc.handle('npu:state', () => ctx.npuState());
  ipc.handle('npu:pickZip', () => ctx.npuPickZip());
  ipc.handle('npu:openTensorRt', () => ctx.npuOpenTensorRt());
  ipc.handle('npu:startupStatus', () => ctx.npuStartupStatus());
  ipc.handle('npu:setStartup', (_event, on: unknown) => ctx.npuSetStartup(on === true));
  ipc.handle('services:health', () => ctx.servicesHealth());
  ipc.handle('services:speech', (_event, input: unknown, voice?: unknown, model?: unknown) => {
    const parsed = speechArgs(input, voice, model);
    if ('error' in parsed) return { ok: false, error: parsed.error };
    return ctx.servicesSpeech(parsed.input, parsed.voice, SUPERTONIC_MODEL);
  });
  ipc.handle('services:transcribe', (_event, audioBase64: unknown, filename?: unknown) => {
    const parsed = transcribeArgs(audioBase64, filename);
    if ('error' in parsed) return { ok: false, error: parsed.error };
    return ctx.servicesTranscribe(parsed.audio, parsed.filename);
  });
  ipc.handle('services:rerank', (_event, query: unknown, documents: unknown) => {
    if (typeof query !== 'string' || query.length < 1 || query.length > 4000) return { ok: false, error: 'That question was not valid.' };
    if (!Array.isArray(documents) || documents.length > 50 || documents.some((item) => typeof item !== 'string' || item.length > 8000)) {
      return { ok: false, error: 'Those passages were not valid.' };
    }
    return ctx.servicesRerank(query, documents);
  });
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
