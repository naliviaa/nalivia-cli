import path from 'node:path';

/** Separa um comando em programa e argumentos, SEM interpretar recursos de shell. */
export function splitCommand(text) {
  const args = [];
  let current = '';
  let quote = null;
  let started = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quote) {
      if (char === quote) quote = null;
      else if (char === '\\' && quote === '"' && /["\\]/.test(text[i + 1] ?? '')) current += text[++i];
      else current += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      started = true;
    } else if (/[\r\n|&;<>`]/.test(char) || (char === '$' && text[i + 1] === '(')) {
      throw new Error('Recursos de shell (|, &&, ;, >, <, $()) não são aceitos. Rode um programa por vez.');
    } else if (/\s/.test(char)) {
      if (started) args.push(current);
      current = '';
      started = false;
    } else {
      current += char;
      started = true;
    }
  }
  if (quote) throw new Error('Aspas não fechadas no comando.');
  if (started) args.push(current);
  if (!args[0]) throw new Error('Comando vazio.');
  return args;
}

const BLOCKED = new Set(['sudo', 'su', 'doas', 'pkexec', 'runas', 'dd', 'shutdown', 'reboot', 'poweroff', 'halt',
  'fdisk', 'parted', 'diskpart', 'format', 'wipefs', 'shred', 'passwd', 'visudo', 'crontab', 'reg', 'bcdedit']);
const DANGEROUS = new Set(['rm', 'rmdir', 'del', 'mv', 'chmod', 'chown', 'kill', 'killall', 'pkill', 'taskkill', 'curl',
  'wget', 'ssh', 'scp', 'rsync', 'nc', 'ncat', 'docker', 'podman', 'apt', 'apt-get', 'dnf', 'snap', 'flatpak', 'pip',
  'pip3', 'systemctl', 'find', 'xargs', 'env', 'sh', 'bash', 'zsh', 'fish', 'dash', 'cmd', 'powershell', 'pwsh', 'gh', 'npx']);

/**
 * Classifica o risco. TODO comando pede autorização; isto só define
 * se ele é bloqueado ou se exige uma confirmação mais forte.
 */
export function classifyCommand([program, ...args]) {
  const name = path.win32.basename(program).toLowerCase().replace(/\.(exe|cmd|bat|com)$/, '');
  if (BLOCKED.has(name) || name.startsWith('mkfs')) return { level: 'block', reason: `"${name}" é bloqueado por segurança` };
  if (name === 'rm') {
    const targets = args.filter((a) => !a.startsWith('-'));
    if (targets.some((t) => /^(\/|~|\.|\.\.|\*|[a-z]:\\?)\/?\*?$/i.test(t) || path.isAbsolute(t) || t.split(/[\\/]/).includes('..'))) {
      return { level: 'block', reason: 'rm em pasta raiz, no projeto inteiro ou fora dele' };
    }
  }
  if (DANGEROUS.has(name)) return { level: 'danger', reason: `"${name}" pode apagar dados, acessar a rede ou executar outros programas` };
  if (/^(node|deno|bun|python[\d.]*|perl|ruby|php)$/.test(name) && args.some((a) => /^(-[a-z]*[cep]|--eval.*|--print.*)$/i.test(a))) {
    return { level: 'danger', reason: 'executa código escrito direto no comando' };
  }
  if (name === 'git') {
    // Qualquer posição: "git -C pasta reset" também conta.
    if (args.some((a) => /^(push|reset|clean|checkout|restore|switch|rebase|filter-branch|config|remote|rm|stash|-c|--exec-path.*|--config-env.*)$/.test(a))) {
      return { level: 'danger', reason: 'altera o histórico, arquivos, configuração ou o repositório remoto' };
    }
  }
  if (/^(npm|pnpm|yarn)$/.test(name) && args.some((a) => /^(i|install|add|ci|publish|exec|x|dlx|uninstall|remove|update)$/.test(a))) {
    return { level: 'danger', reason: 'baixa, publica ou executa pacotes' };
  }
  return { level: 'ask' };
}
