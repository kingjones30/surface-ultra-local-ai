/** The builder picker's Auto entry: the top recommended builder for this PC, resolved when the build starts. */
export const BUILDER_AUTO = 'auto';

/**
 * Which builder stays selected. Auto stays until the user picks a model, because this PC's memory is read after the
 * first render and the Auto pick can arrive late; a picked model that is no longer offered falls back to Auto.
 */
export function keptBuilderChoice(current: string, choices: readonly { id: string }[]): string {
  if (current === BUILDER_AUTO) return current;
  return choices.some((choice) => choice.id === current) ? current : BUILDER_AUTO;
}

/** Who does the building: set by the setup wizard's local-model path, so Build and Deploy start on the local model. */
export type BuildWith = 'copilot' | 'local';
const BUILD_WITH_KEY = 'su.build.with';

export function readBuildWith(): BuildWith | null {
  try {
    const value = localStorage.getItem(BUILD_WITH_KEY);
    return value === 'local' || value === 'copilot' ? value : null;
  } catch {
    return null;
  }
}

export function saveBuildWith(value: BuildWith): void {
  try { localStorage.setItem(BUILD_WITH_KEY, value); } catch { /* convenience only */ }
}
