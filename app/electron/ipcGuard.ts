export function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  if (typeof error === 'string' && error.trim()) return error.trim();
  return 'Something went wrong.';
}

/** IPC handlers return this instead of rejecting into the window. */
export async function guardedResult(fn: () => Promise<unknown> | unknown): Promise<unknown> {
  try {
    return await fn();
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}
