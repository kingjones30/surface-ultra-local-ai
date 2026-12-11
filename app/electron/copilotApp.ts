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

/** How many Copilot app processes COPILOT_CLOSE_SCRIPT reported left; null when it printed no count. */
export function copilotLeft(output: string): number | null {
  const m = /left=(\d+)/.exec(output);
  return m ? Number(m[1]) : null;
}
