/**
 * The PowerShell that closes the GitHub Copilot app. It asks its windows to close first. The app also runs in the
 * background with no window (measured on a Surface: github.exe running, nothing on screen, so "Close Copilot for me"
 * did nothing), and then there is no window to ask, so whatever is still running after 8 s is ended together with its
 * helper processes (taskkill /T). Prints how many Copilot app processes are left as `left=<n>`.
 */
export const COPILOT_CLOSE_SCRIPT = [
  "$app = { @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path -like '*\\GitHub Copilot\\*' }) }",
  '& $app | ForEach-Object { $_.CloseMainWindow() | Out-Null }',
  '$until = (Get-Date).AddSeconds(8)',
  'while ((& $app).Count -gt 0 -and (Get-Date) -lt $until) { Start-Sleep -Milliseconds 400 }',
  "& $app | ForEach-Object { & (Join-Path ([Environment]::SystemDirectory) 'taskkill.exe') /PID $_.Id /T /F 2>$null | Out-Null }",
  '$until = (Get-Date).AddSeconds(5)',
  'while ((& $app).Count -gt 0 -and (Get-Date) -lt $until) { Start-Sleep -Milliseconds 300 }',
  "'left=' + (& $app).Count",
].join('; ');

/** What the page shows when the app could not be closed: the manual path still works. */
export const COPILOT_OPEN_REFUSAL = 'The GitHub Copilot app is running. Close it first, then try again.';

export interface CopilotCloser {
  copilotStatus: () => Promise<{ running: boolean }>;
  copilotClose: () => Promise<{ ok: boolean }>;
  copilotOpen: () => Promise<{ ok: boolean; error?: string }>;
}

/**
 * Runs `work` with the GitHub Copilot app closed, then opens it again. The app keeps its database open and would
 * overwrite the change, so the scripts refuse while it runs. Same close-change-open as the Copilot connect flow:
 * callers run it from an explicit user action ("Repair all", "Add to Copilot"), and fall back to the manual
 * close-first message when the app cannot be closed.
 */
export async function withCopilotClosed<T>(deps: CopilotCloser, work: () => Promise<T>): Promise<{ result: T; reopened: boolean }> {
  const before = await deps.copilotStatus().catch(() => ({ running: false }));
  const wasOpen = before.running === true;
  if (wasOpen) {
    await deps.copilotClose().catch(() => ({ ok: false }));
    const after = await deps.copilotStatus().catch(() => ({ running: true }));
    if (after.running) throw new Error(COPILOT_OPEN_REFUSAL);
  }
  try {
    const result = await work();
    const reopened = !wasOpen || (await deps.copilotOpen().catch(() => ({ ok: false }))).ok === true;
    return { result, reopened };
  } catch (err) {
    if (wasOpen) {
      try { await deps.copilotOpen(); } catch { /* best effort: the user can open it from the Start menu */ }
    }
    throw err;
  }
}

/** How many Copilot app processes COPILOT_CLOSE_SCRIPT reported left; null when it printed no count. */
export function copilotLeft(output: string): number | null {
  const m = /left=(\d+)/.exec(output);
  return m ? Number(m[1]) : null;
}
