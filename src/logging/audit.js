import fs from 'node:fs';

const SECRET_PATTERNS = [
  /\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|sk-[\w-]{20,}|AKIA[0-9A-Z]{16}|xox[abpr]-[\w-]{10,})\b/g,
  /((?:password|passwd|senha|secret|token|api[_-]?key)["']?\s*[=:]\s*["']?)[^\s"',;]+/gi,
  /(\/\/[^/\s:@]+:)[^@\s/]+(?=@)/g,
];

/** Esconde segredos conhecidos. É uma rede de proteção, não uma garantia. */
export function redact(text) {
  const [tokens, assignments, urls] = SECRET_PATTERNS;
  return String(text)
    .replace(tokens, '[OCULTO]')
    .replace(assignments, '$1[OCULTO]')
    .replace(urls, '$1[OCULTO]');
}

/** Registro das ações: uma linha JSON por evento. */
export class AuditLog {
  constructor(file) { this.file = file; }

  write(event, data = {}) {
    const clean = Object.fromEntries(Object.entries(data).map(([key, value]) =>
      [key, typeof value === 'string' ? redact(value).slice(0, 500) : value]));
    const line = JSON.stringify({ time: new Date().toISOString(), event, ...clean });
    fs.appendFileSync(this.file, `${line}\n`, { mode: 0o600 });
  }

  tail(count = 20) {
    try {
      return fs.readFileSync(this.file, 'utf8').trim().split('\n').filter(Boolean).slice(-count).map((l) => JSON.parse(l));
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  }
}
