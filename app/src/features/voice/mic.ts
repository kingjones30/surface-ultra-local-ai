import { bytesToBase64, encodeWav } from './wav';

const BARS = 28;

export interface MicCapture {
  stop: () => { base64: string };
}

export async function openMic(
  ctx: AudioContext,
  levelRef: { current: number },
  binsRef: { current: number[] },
): Promise<MicCapture> {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('Microphone recording is not available here.');
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const source = ctx.createMediaStreamSource(stream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 256;
  const processor = ctx.createScriptProcessor(4096, 1, 1);
  const mute = ctx.createGain();
  mute.gain.value = 0;
  const chunks: Float32Array[] = [];
  let length = 0;
  const freq = new Uint8Array(analyser.frequencyBinCount);
  processor.onaudioprocess = (event) => {
    const data = event.inputBuffer.getChannelData(0);
    chunks.push(new Float32Array(data));
    length += data.length;
    let sum = 0;
    for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
    levelRef.current = Math.min(1, Math.sqrt(sum / Math.max(1, data.length)) * 4);
    analyser.getByteFrequencyData(freq);
    const step = Math.max(1, Math.floor(freq.length / BARS));
    const next: number[] = [];
    for (let i = 0; i < BARS; i++) next.push((freq[i * step] ?? 0) / 255);
    binsRef.current = next;
  };
  source.connect(analyser);
  analyser.connect(processor);
  processor.connect(mute);
  mute.connect(ctx.destination);
  return {
    stop: () => {
      processor.disconnect();
      analyser.disconnect();
      source.disconnect();
      mute.disconnect();
      stream.getTracks().forEach((track) => track.stop());
      levelRef.current = 0;
      binsRef.current = [];
      const samples = new Float32Array(length);
      let offset = 0;
      for (const chunk of chunks) { samples.set(chunk, offset); offset += chunk.length; }
      return { base64: bytesToBase64(encodeWav(samples, ctx.sampleRate)) };
    },
  };
}
