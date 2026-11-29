/** Pull finished sentences out of a growing reply. A period keeps its sentence open until the next character arrives, and a decimal like 3.14 is not a break. */
export function takeCompleteSentences(text: string, flush: boolean): { ready: string[]; rest: string } {
  const ready: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch !== '.' && ch !== '!' && ch !== '?') continue;
    const prev = i > 0 ? text[i - 1] : '';
    const nextIndex = i + 1;
    if (nextIndex >= text.length) {
      if (!flush) break;
      const sentence = text.slice(start).trim();
      if (sentence) ready.push(sentence);
      return { ready, rest: '' };
    }
    const next = text[nextIndex];
    if (ch === '.' && /\d/.test(prev) && /\d/.test(next)) continue;
    if (!/\s/.test(next)) continue;
    const sentence = text.slice(start, nextIndex).trim();
    if (sentence) ready.push(sentence);
    let cursor = nextIndex + 1;
    while (cursor < text.length && /\s/.test(text[cursor])) cursor++;
    start = cursor;
    i = cursor - 1;
  }
  return { ready, rest: text.slice(start) };
}
