import type { Passage } from './types';

export const DOCS_RULE = 'If the answer is not in the passages, say you cannot find it in these documents.';

export function passageWhere(fileName: string, page: number | null, pageEnd: number | null): string {
  if (page == null) return fileName;
  if (pageEnd != null && pageEnd !== page) return `${fileName}, pages ${page}-${pageEnd}`;
  return `${fileName}, page ${page}`;
}

export function buildDocsMessages(question: string, passages: Passage[]): { role: string; content: string }[] {
  const body = passages.map((passage) => `[${passage.n}] (${passageWhere(passage.fileName, passage.page, passage.pageEnd)})\n${passage.text}`).join('\n\n');
  const system = [
    'You answer questions about the user\'s own documents.',
    'Use only the numbered passages in the question.',
    'When you use a passage, cite its number in square brackets, like [1].',
    DOCS_RULE,
    'Do not use anything you were not given.',
  ].join(' ');
  return [
    { role: 'system', content: system },
    { role: 'user', content: `${body}\n\nQuestion: ${question}` },
  ];
}
