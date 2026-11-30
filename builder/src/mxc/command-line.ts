/** Quote one argv element the way the Windows command-line parser expects. */
export function quoteWindowsArg(arg: string): string {
  if (arg.length === 0) return '""';
  if (!/[\t\n\v\f "]/.test(arg)) return arg;
  let out = '"';
  let slashes = 0;
  for (const ch of arg) {
    if (ch === '\\') {
      slashes += 1;
      continue;
    }
    if (ch === '"') {
      out += '\\'.repeat(slashes * 2 + 1);
      out += '"';
      slashes = 0;
      continue;
    }
    if (slashes > 0) {
      out += '\\'.repeat(slashes);
      slashes = 0;
    }
    out += ch;
  }
  if (slashes > 0) out += '\\'.repeat(slashes * 2);
  out += '"';
  return out;
}

export function windowsCommand(args: readonly string[]): string {
  return args.map(quoteWindowsArg).join(' ');
}

/**
 * One PowerShell single-quoted literal. PowerShell does not expand `$(...)` or
 * treat `&`, `|`, or `;` specially inside single quotes. A `'` is doubled.
 * This is for script text. `powershell.exe -File` does not use these quotes:
 * it treats a line of single-quoted tokens as a script.
 */
export function quotePowerShellLiteral(arg: string): string {
  if (arg.includes('\0') || arg.includes('\r') || arg.includes('\n')) {
    throw new Error('PowerShell argument contains a character that is not allowed.');
  }
  if (arg.length > 4000) throw new Error('PowerShell argument is too long.');
  return `'${arg.replace(/'/g, "''")}'`;
}

function assertPowerShellArg(arg: string): void {
  // ASCII controls and Unicode line separators can split a command line.
  // -File keeps the rest literal, which was measured, but it cannot see past a break.
  if (/[\u0000-\u001F\u007F]/.test(arg) || arg.includes('\u2028') || arg.includes('\u2029')) {
    throw new Error('PowerShell argument contains a character that is not allowed.');
  }
  if (arg.length > 4000) throw new Error('PowerShell argument is too long.');
}

/**
 * Command line for `powershell.exe -File`. Arguments after `-File` are literal on
 * Windows PowerShell 5.1 (measured: `$(...)`, backticks, `&`, `|`, `;`, and `%VAR%`
 * are not expanded). Quote with Windows command-line rules so spaces, embedded
 * quotes, and a trailing backslash round-trip. Do not single-quote `-NoProfile`
 * and the other tokens: PowerShell then parses the line as a script.
 */
export function powershellCommand(args: readonly string[]): string {
  for (const arg of args) assertPowerShellArg(arg);
  return windowsCommand(args);
}
