import http from 'node:http';
import { loopbackVoices } from './speechModel';

export function fetchVoices(port: number): Promise<{ model: string | null; voices: string[] }> {
  const target = loopbackVoices(port);
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: target.hostname, port: target.port, path: target.path, method: 'GET', timeout: 8000 }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk) => chunks.push(chunk as Buffer));
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        if ((res.statusCode ?? 0) !== 200) {
          reject(new Error(body.trim() ? `The services answered ${res.statusCode}: ${body.trim().slice(0, 300)}` : `The services answered ${res.statusCode ?? 0}.`));
          return;
        }
        try {
          const parsed = JSON.parse(body) as { model?: unknown; voices?: unknown };
          const voices = Array.isArray(parsed.voices) ? parsed.voices.filter((voice): voice is string => typeof voice === 'string' && voice.length > 0) : [];
          resolve({ model: typeof parsed.model === 'string' ? parsed.model : null, voices });
        } catch {
          reject(new Error('The services did not return a voice list.'));
        }
      });
    });
    req.on('timeout', () => req.destroy(new Error('The services did not answer in time.')));
    req.on('error', reject);
    req.end();
  });
}
