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
