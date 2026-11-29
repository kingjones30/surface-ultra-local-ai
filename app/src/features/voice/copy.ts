import { voiceCopy as setup } from '../../copy/voice';
import type { RouterTimings } from './sse';

export const voiceCopy = {
  ...setup,
  title: 'Voice',
  desc: 'Hold to talk. This PC listens, answers, and speaks.',
  local: (port: number) => `Speech and answers stay on this PC. The services listen on http://127.0.0.1:${port}.`,
  assistantPreview: 'Talking with the assistant is available in the installed app. Nothing here is a sample conversation.',
  servicesDown: 'The speech services are not running.',
  routerDown: 'The model router is not running.',
  noModel: 'No chat model is downloaded yet.',
  noModelAction: 'Go to Models',
  startServices: 'Start speech services',
  startRouter: 'Start the router',
  hold: 'Hold to talk',
  listening: 'Listening…',
  transcribing: 'Writing down what you said…',
  thinking: 'Thinking…',
  speaking: 'Speaking…',
  spaceHint: 'Hold the button, or hold the space bar.',
  micHint: 'The first time, the laptop asks to use the microphone. Nothing is recorded until you allow it.',
  voiceLabel: 'Speaking voice',
  noVoices: 'The services did not list any voices.',
  voicesFailed: (detail: string) => `Could not load voices: ${detail}`,
  modelLine: (id: string) => `Answering with ${id}.`,
  slowFirst: 'The first reply after a local model loads can take about half a minute.',
  you: 'You',
  reply: 'Reply',
  heardFor: (seconds: number) => `${seconds}s of audio`,
  wroteIn: (seconds: number) => `written down in ${seconds}s`,
  spokeFor: (seconds: number) => `${seconds}s spoken`,
  spokeIn: (seconds: number) => `spoken in ${seconds}s`,
  noSpeed: 'The router did not report a speed for this reply.',
  generatedRate: (n: number) => `${n} tok/s generated`,
  readRate: (n: number) => `${n} tok/s read`,
  generatedCount: (n: number) => `${n} tokens generated`,
  readCount: (n: number) => `${n} tokens read`,
  draftCount: (n: number) => `${n} draft tokens`,
  draftKept: (n: number) => `${n} draft tokens accepted`,
  chatFailed: (detail: string) => `Could not chat: ${detail}`,
  speechFailed: (detail: string) => `Could not speak: ${detail}`,
};

export function timingPhrases(timings: RouterTimings | null): string[] {
  if (!timings) return [];
  const lines: string[] = [];
  if (timings.predictedPerSecond !== null) lines.push(voiceCopy.generatedRate(timings.predictedPerSecond));
  if (timings.promptPerSecond !== null) lines.push(voiceCopy.readRate(timings.promptPerSecond));
  if (timings.predictedN !== null) lines.push(voiceCopy.generatedCount(timings.predictedN));
  if (timings.promptN !== null) lines.push(voiceCopy.readCount(timings.promptN));
  if (timings.draftN !== null) lines.push(voiceCopy.draftCount(timings.draftN));
  if (timings.draftNAccepted !== null) lines.push(voiceCopy.draftKept(timings.draftNAccepted));
  return lines;
}
