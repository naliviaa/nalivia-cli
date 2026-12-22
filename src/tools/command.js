import { spawn, spawnSync } from 'node:child_process';
import { z } from 'zod';
import { classifyCommand, splitCommand } from '../permissions/commands.js';

const WINDOWS_SCRIPTS = /^(npm|npx|pnpm|yarn)$/i;
const MAX_CAPTURE = 2_000_000;

/** Remove do ambiente variáveis com cara de segredo. */
function safeEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => !/TOKEN|SECRET|PASSW|API_?KEY|CREDENTIAL|PRIVATE_KEY/i.test(name)));
}

function killTree(child) {
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
  else try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
}

export function runProcess([program, ...args], { cwd, timeoutMs, signal }) {
  signal?.throwIfAborted();
  // No Windows, npm e similares são scripts .cmd e precisam do cmd.exe.
  const viaShell = process.platform === 'win32' && WINDOWS_SCRIPTS.test(program);
  if (viaShell && args.some((a) => !/^[\w@./\\:=+,-]+$/.test(a))) throw new Error('Argumento com caractere especial não é aceito para este comando no Windows.');
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, {
      cwd, env: safeEnv(), shell: viaShell, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    let ended = null;
    const collect = (text) => {
      output += text;
      if (output.length > MAX_CAPTURE) output = output.slice(-MAX_CAPTURE / 2);
    };
    child.stdout.setEncoding('utf8').on('data', collect);
    child.stderr.setEncoding('utf8').on('data', collect);
    const stop = (why) => { ended = why; killTree(child); };
    const timer = setTimeout(() => stop('timeout'), timeoutMs);
    const onAbort = () => stop('cancelado');
    signal?.addEventListener('abort', onAbort, { once: true });
    const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); };
    child.once('error', (error) => { cleanup(); reject(error.code === 'ENOENT' ? new Error(`Programa não encontrado: ${program}`) : error); });
    child.once('close', (code) => { cleanup(); resolve({ code, output, ended }); });
  });
}

/* eslint-disable-next-line no-control-regex */
const stripAnsi = (text) => text.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '');

/** Mantém o começo e o fim: em testes, o resumo costuma estar no final. */
export function trimMiddle(text, max) {
  if (text.length <= max) return text;
  const head = Math.floor(max * 0.4);
  return `${text.slice(0, head)}\n… (${text.length - max} caracteres omitidos) …\n${text.slice(-(max - head))}`;
}

export const commandTools = [{
  name: 'run_command',
  description: 'Executa um programa na pasta do projeto, por exemplo "npm test". Sem pipes, && ou redirecionamentos.',
  schema: z.object({ command: z.string().min(1).max(2000) }),
  prepare({ command }, ctx) {
    const argv = splitCommand(command);
    return {
      ...classifyCommand(argv),
      summary: `executar: ${command}`,
      key: JSON.stringify(argv),
      run: async ({ signal }) => {
        const { code, output, ended } = await runProcess(argv, { cwd: ctx.workspace.root, timeoutMs: ctx.config.commandTimeoutSeconds * 1000, signal });
        const status = ended === 'timeout' ? `INTERROMPIDO: passou de ${ctx.config.commandTimeoutSeconds}s` : ended ? 'CANCELADO' : `código de saída: ${code}`;
        ctx.lastCommand = { command, code, ended };
        return `${status}\n${trimMiddle(stripAnsi(output).trim(), 5000) || '(sem saída)'}`;
      },
    };
  },
}];
