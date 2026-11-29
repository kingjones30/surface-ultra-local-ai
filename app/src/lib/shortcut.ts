/** True when a global shortcut should not run because the user is typing somewhere else. */
export function shortcutBlockedTarget(tag: string, editable: boolean, isComposer: boolean): boolean {
  if (isComposer) return false;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || editable;
}

export function shortcutBlocked(target: EventTarget | null, composer: HTMLElement | null): boolean {
  if (typeof HTMLElement === 'undefined' || !(target instanceof HTMLElement)) return false;
  const isComposer = !!composer && (target === composer || composer.contains(target));
  return shortcutBlockedTarget(target.tagName, target.isContentEditable, isComposer);
}
