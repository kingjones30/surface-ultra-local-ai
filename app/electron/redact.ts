const SECRET_VALUE = /(?:bearer\s+)[A-Za-z0-9._+/=-]{8,}|sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,}|hf_[A-Za-z0-9]{8,}|AKIA[0-9A-Z]{8,}/gi;

const SECRET_ASSIGN = /((?:api[_-]?key|token|secret|password|authorization|hf_token|github_token)\s*[=:]\s*)(\S+)/gi;

/** Remove tokens and key assignments before a line is shown, copied, or saved. */
export function redactSecrets(line: string): string {
  if (!line) return line;
  return line.replace(SECRET_VALUE, '[redacted]').replace(SECRET_ASSIGN, '$1[redacted]');
}
