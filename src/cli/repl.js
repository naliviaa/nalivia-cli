import readline from 'node:readline/promises';
import { runSlashCommand } from './commands.js';
import { diagnoseTests } from './diagnose.js';
import { bold, colorDiff, dim, falseClaimNote, formatAudits, formatSources, green, originNote, pink, red, sanitize, unverifiedNote, yellow } from './ui.js';

const say = (text = '') => process.stdout.write(`${text}\n`);

export async function startRepl(app) {
  const { agent, ctx, memory, permissions, config } = app;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, historySize: 200 });
  const session = { conversationId: null };
  let controller = null;
  let closed = false;
  rl.on('close', () => { closed = true; controller?.abort(); });
  rl.on('SIGINT', () => {
    if (controller) controller.abort();
    else rl.close();
  });

  permissions.confirm = async (plan) => {
    const danger = plan.level === 'danger';
    say(`\n${danger ? red(bold('ATENÇÃO')) : yellow(bold('AUTORIZAÇÃO'))} ${bold(sanitize(plan.summary))}`);
    if (plan.reason) say(dim(`  motivo: ${sanitize(plan.reason)}`));
    if (plan.detail) say(colorDiff(plan.detail));
    const question = danger ? 'Digite "sim" por extenso para permitir: ' : `Permitir? [s] sim  [n] não${plan.canRemember ? `  [t] ${sanitize(plan.rememberLabel ?? 'sempre este, nesta sessão')}` : ''}: `;
    const answer = (await rl.question(question, { signal: controller?.signal })).trim().toLowerCase();
    if (danger) return answer === 'sim' ? 'yes' : 'no';
    if (answer === 't' && plan.canRemember) return 'always';
    return ['s', 'sim'].includes(answer) ? 'yes' : 'no';
  };

  let waiting = false;
  const clearWaiting = () => {
    if (waiting) process.stdout.write('\r\u001b[2K');
    waiting = false;
  };
  let wrote = false;
  agent.ui = {
    onThinking: () => { process.stdout.write(dim('pensando… (Ctrl+C cancela)')); waiting = true; wrote = false; },
    onToken: (token) => { clearWaiting(); wrote = true; process.stdout.write(sanitize(token)); },
    onMessageEnd: () => { clearWaiting(); if (wrote) say(); },
    onSpecialist: (name) => say(dim(`especialista: ${name}`)),
    onRetry: () => say(dim('  ↻ não deu certo; tentando outro caminho')),
    onToolStart: (summary) => say(dim(`  ▸ ${sanitize(summary)}`)),
    onToolEnd: (_name, result) => { if (!result.ok) say(dim(`    ✗ ${sanitize(result.content.split('\n')[0])}`)); },
  };

  const runTurn = async (input) => {
    const edits = ctx.undoStack.length;
    ctx.audits.length = 0;
    const { answer, searched, toolsUsed, stats, turn } = await agent.run(input, { signal: controller.signal });
    session.conversationId ??= memory.createConversation(ctx.workspace.root, input);
    memory.addMessages(session.conversationId, turn);
    if (ctx.audits.length) say(`\n${formatAudits(ctx.audits)}`);
    const sources = formatSources(ctx.sources);
    if (sources) say(`\n${sources}`);
    const warning = falseClaimNote(answer, ctx.undoStack.length - edits);
    if (warning) say(yellow(warning));
    const unverified = unverifiedNote(searched, ctx.sources);
    if (unverified) say(red(bold(unverified)));
    say(dim(`${originNote({ toolsUsed, sources: ctx.sources })} · ${stats.tokensPerSecond.toFixed(1)} tokens/s`));
  };

  const handle = async (line) => {
    if (!line.startsWith('/')) return runTurn(line);
    const action = await runSlashCommand(line, app, session);
    if (action.exit) return rl.close();
    if (action.confirmClear) {
      const answer = await rl.question('Apagar TODAS as conversas e memórias, de todos os projetos? Digite "apagar": ', { signal: controller.signal });
      if (answer.trim() !== 'apagar') return say('Nada foi apagado.');
      memory.clearAll();
      agent.messages = [];
      session.conversationId = null;
      return say('Memória apagada.');
    }
    if (action.ask) return runTurn(action.ask);
    if ('diagnose' in action) {
      const report = await diagnoseTests(app, {
        command: action.diagnose, signal: controller.signal, runTurn,
        say: (summary) => say(dim(`  ▸ ${sanitize(summary)}`)),
      });
      return say(`\n${(report.passed ? green : red)(bold(sanitize(report.text)))}`);
    }
    return say(action.text);
  };

  say(`${pink(bold('nalivia'))} ${app.version} · ${config.model} · ${ctx.workspace.root}`);
  say(dim('/ajuda mostra os comandos · /sair encerra'));
  try {
    while (!closed) {
      const line = (await rl.question(`\n${pink('❯')} `)).trim();
      if (!line) continue;
      controller = new AbortController();
      try {
        await handle(line);
      } catch (error) {
        clearWaiting();
        say(controller.signal.aborted ? dim('\nCancelado.') : red(`Erro: ${sanitize(error.message)}`));
      } finally {
        controller = null;
      }
    }
  } catch (error) {
    // readline rejeita a pergunta pendente quando é fechado
    if (!closed) throw error;
  } finally {
    rl.close();
  }
}
