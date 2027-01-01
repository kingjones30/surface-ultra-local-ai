// Writes a file only when what it holds is something else, so that a build which changes nothing builds nothing again.
import fs from 'node:fs';

export function put(file, now) {
  const data = Buffer.from(now);
  let was;
  try {
    was = fs.readFileSync(file);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (!was?.equals(data)) fs.writeFileSync(file, data);
}
