export function parseCitations(text: string, passageCount: number): number[] {
  if (passageCount < 1) return [];
  const found = new Set<number>();
  const re = /\[(\d{1,4})\]/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text))) {
    const n = Number(match[1]);
    if (n >= 1 && n <= passageCount) found.add(n);
  }
  return [...found].sort((a, b) => a - b);
}
