import { base64ToBytes } from './wav';

const BARS = 28;

export function playWavBase64(
  ctx: AudioContext,
  base64: string,
  levelRef: { current: number },
  binsRef: { current: number[] },
  signal: AbortSignal,
): Promise<void> {
  const bytes = base64ToBytes(base64);
  const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  return new Promise((resolve, reject) => {
    ctx.decodeAudioData(copy as ArrayBuffer).then((audio) => {
      if (signal.aborted) { resolve(); return; }
      const source = ctx.createBufferSource();
      source.buffer = audio;
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      analyser.connect(ctx.destination);
      const freq = new Uint8Array(analyser.frequencyBinCount);
      const time = new Uint8Array(analyser.fftSize);
      let frame = 0;
      const tick = () => {
        analyser.getByteTimeDomainData(time);
        analyser.getByteFrequencyData(freq);
        let sum = 0;
        for (let i = 0; i < time.length; i++) {
          const sample = (time[i] - 128) / 128;
          sum += sample * sample;
        }
        levelRef.current = Math.min(1, Math.sqrt(sum / Math.max(1, time.length)) * 3);
        const step = Math.max(1, Math.floor(freq.length / BARS));
        const next: number[] = [];
        for (let i = 0; i < BARS; i++) next.push((freq[i * step] ?? 0) / 255);
        binsRef.current = next;
        frame = requestAnimationFrame(tick);
      };
      const finish = () => {
        cancelAnimationFrame(frame);
        levelRef.current = 0;
        binsRef.current = [];
        resolve();
      };
      source.onended = finish;
      const stop = () => { try { source.stop(); } catch { /* already stopped */ } };
      if (signal.aborted) { finish(); return; }
      signal.addEventListener('abort', stop, { once: true });
      frame = requestAnimationFrame(tick);
      source.start();
    }).catch(reject);
  });
}
