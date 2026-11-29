// The three prompts from scripts/Bench-Model.ps1, including the same token caps.
export type SpeedKind = 'prose' | 'codeEdit' | 'longPrompt';

export interface BenchPrompt {
  kind: SpeedKind;
  prompt: string;
  maxTokens: number;
}

export function benchPrompts(): BenchPrompt[] {
  const handlers = Array.from({ length: 40 }, (_, i) => {
    const n = i + 1;
    return `def handler_${n}(request, user_id):\n    data = load_record(user_id)\n    if data is None:\n        return error_response(404)\n    return render(data, request)\n`;
  });
  const code = handlers.join('\n');
  const lines = Array.from({ length: 300 }, (_, i) => {
    const n = i + 1;
    return `Log line ${n}: service=api status=200 latency_ms=${n % 97} user=u${n % 13} path=/v1/items/${n}`;
  });
  return [
    { kind: 'prose', prompt: 'Explain in about 150 words how a hash map handles collisions.', maxTokens: 400 },
    {
      kind: 'codeEdit',
      prompt: `Here is a Python file:\n\n${code}\n\nRewrite the whole file exactly, but rename load_record to fetch_record everywhere. Output only the code.`,
      maxTokens: 800,
    },
    {
      kind: 'longPrompt',
      prompt: `${lines.join('\n')}\n\nSummarize the latency pattern in two sentences.`,
      maxTokens: 200,
    },
  ];
}
