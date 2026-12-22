import fs from 'node:fs';
import path from 'node:path';

const isInside = (root, target) => {
  const relative = path.relative(root, target);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
};

/** Resolve links simbólicos mesmo quando o final do caminho ainda não existe. */
function realPathOf(target) {
  const pending = [];
  let current = target;
  for (;;) {
    try {
      return path.join(fs.realpathSync(current), ...pending);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      // Um link quebrado existe, mas aponta para algo que não existe: recusar.
      if (fs.lstatSync(current, { throwIfNoEntry: false })) throw new Error(`Link simbólico quebrado: ${current}`);
      const parent = path.dirname(current);
      if (parent === current) throw error;
      pending.unshift(path.basename(current));
      current = parent;
    }
  }
}

const SENSITIVE = [
  /^\.env(\..+)?$/i, /^id_(rsa|dsa|ecdsa|ed25519)/i, /\.(pem|key|p12|pfx|kdbx|keystore|jks)$/i,
  /^\.(npmrc|netrc|pgpass|git-credentials|bash_history|zsh_history)$/i, /^credentials(\..+)?$/i,
  /^\.(ssh|gnupg|aws|azure|kube|docker|mozilla|thunderbird)$/i, /^\.config$/i,
];

export class Workspace {
  constructor(root, extraDirs = []) {
    this.root = fs.realpathSync(root);
    this.roots = [this.root, ...extraDirs.map((dir) => fs.realpathSync(dir))];
  }

  resolve(input) {
    if (input.includes('\0')) throw new Error('Caminho inválido.');
    const real = realPathOf(path.resolve(this.root, input));
    if (!this.roots.some((root) => isInside(root, real))) {
      throw new Error(`Acesso negado: "${input}" está fora das pastas permitidas.`);
    }
    return real;
  }

  relative(file) {
    return isInside(this.root, file) ? path.relative(this.root, file) || '.' : file;
  }

  #parts(file) {
    const root = this.roots.find((r) => isInside(r, file)) ?? this.root;
    return path.relative(root, file).split(path.sep);
  }

  isSensitive(file) {
    return this.#parts(file).some((part) => part !== '.env.example' && SENSITIVE.some((re) => re.test(part)));
  }

  isGitInternal(file) {
    return this.#parts(file).some((part) => part.toLowerCase() === '.git');
  }
}
