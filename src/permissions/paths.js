import fs from 'node:fs';
import os from 'node:os';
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

// Fora do projeto: arquivos que o sistema executa sozinho ou dos quais ele depende.
const SYSTEM = process.platform === 'win32'
  ? /^[a-z]:\\(windows|program files|program files \(x86\)|programdata)(\\|$)|\\start menu\\|\\windowspowershell\\|\\powershell\\/i
  : /^\/(etc|usr|bin|sbin|lib\w*|boot|root|var|opt|run|System|Library)(\/|$)|\/\.(bashrc|bash_\w+|profile|zshrc|zprofile|zshenv|gitconfig|local|nvm)(\/|$)/;
const VIRTUAL = /^\/(proc|sys|dev)(\/|$)/;

export const isSensitiveName = (name) => name !== '.env.example' && SENSITIVE.some((re) => re.test(name));

const expandHome = (input) => (/^~(?=$|[\\/])/.test(input) ? path.join(os.homedir(), input.slice(1)) : input);

export class Workspace {
  /** @param protectedDirs pastas da própria nalivia, que ela nunca pode alterar */
  constructor(root, extraDirs = [], protectedDirs = []) {
    this.root = fs.realpathSync(root);
    /** Último arquivo ou pasta usado na conversa. */
    this.focus = null;
    this.roots = [this.root, ...extraDirs.map((dir) => fs.realpathSync(dir))];
    this.protectedDirs = protectedDirs.map((dir) => fs.realpathSync(dir));
  }

  resolve(input) {
    if (input.includes('\0')) throw new Error('Caminho inválido.');
    // Só consultar um caminho de rede no Windows já envia suas credenciais ao servidor.
    if (process.platform === 'win32' && /^[\\/]{2}/.test(input)) throw new Error('Caminhos de rede não são aceitos.');
    return realPathOf(path.resolve(this.root, expandHome(input)));
  }

  /** Dentro do projeto (ou de extraDirs). O resto do computador exige autorização. */
  isInside(file) { return this.roots.some((root) => isInside(root, file)); }

  readAccess(file) {
    if (VIRTUAL.test(file)) return { level: 'block', reason: 'arquivo interno do sistema' };
    if (this.isSensitive(file)) return { level: 'danger', reason: 'pode conter senhas, chaves ou dados privados' };
    if (!this.isInside(file)) return { level: 'ask', reason: 'fora da pasta do projeto' };
    return { level: 'read' };
  }

  writeAccess(file) {
    if (VIRTUAL.test(file)) return { level: 'block', reason: 'arquivo interno do sistema' };
    if (this.isGitInternal(file)) return { level: 'block', reason: 'arquivos internos do Git' };
    if (this.protectedDirs.some((dir) => isInside(dir, file))) return { level: 'block', reason: 'configuração, memória e registros da própria nalivia' };
    if (this.isSensitive(file)) return { level: 'danger', reason: 'arquivo sensível' };
    if (!this.isInside(file)) {
      return SYSTEM.test(file)
        ? { level: 'danger', reason: 'arquivo de sistema ou de inicialização, fora do projeto' }
        : { level: 'ask', reason: 'fora da pasta do projeto' };
    }
    return { level: 'ask' };
  }

  relative(file) {
    return isInside(this.root, file) ? path.relative(this.root, file) || '.' : file;
  }

  #parts(file) {
    const root = this.roots.find((r) => isInside(r, file));
    return (root ? path.relative(root, file) : file).split(path.sep);
  }

  isSensitive(file) {
    return this.#parts(file).some(isSensitiveName);
  }

  isGitInternal(file) {
    return this.#parts(file).some((part) => part.toLowerCase() === '.git');
  }
}
