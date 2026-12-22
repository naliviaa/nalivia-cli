import fs from 'node:fs';
import path from 'node:path';

/** Descobre como o projeto roda os testes. */
export function detectTestCommand(root) {
  try {
    const { scripts } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    if (scripts?.test && !scripts.test.includes('no test specified')) return 'npm test';
  } catch { /* não é um projeto Node */ }
  if (['js', 'ts', 'mjs', 'cjs', 'mts'].some((ext) => fs.existsSync(path.join(root, `playwright.config.${ext}`)))) return 'npx --no-install playwright test --reporter=line';
  if (['pytest.ini', 'pyproject.toml', 'conftest.py'].some((f) => fs.existsSync(path.join(root, f)))) return 'python3 -m pytest -q';
  return null;
}

/**
 * Fluxo guiado pelo código: testar → investigar → testar de novo.
 * O resultado final vem do código de saída, não da opinião do modelo.
 */
export async function diagnoseTests(app, { command, signal, runTurn, say }) {
  const test = command ?? detectTestCommand(app.ctx.workspace.root);
  if (!test) throw new Error('Não descobri como rodar os testes. Use: /testes <comando>');
  const run = async () => {
    app.ctx.lastCommand = null;
    const result = await app.registry.execute('run_command', { command: test }, { signal, onStart: say });
    if (!app.ctx.lastCommand) throw new Error(result.content);
    return { passed: app.ctx.lastCommand.code === 0 && !app.ctx.lastCommand.ended, output: result.content };
  };
  const first = await run();
  if (first.passed) return { passed: true, text: `RESULTADO: os testes passaram (${test}).` };

  const edits = app.ctx.undoStack.length;
  await runTurn(`O comando "${test}" falhou. Saída:\n${first.output}\n\nInvestigue: leia o teste que falhou e o código testado, encontre a causa e corrija com edit_file. Não apague nem enfraqueça testes só para passarem. Termine com um relatório: testes que falharam, causa, correção.`);
  const changed = [...new Set(app.ctx.undoStack.slice(edits).map((e) => app.ctx.workspace.relative(e.file)))];
  if (!changed.length) return { passed: false, text: 'RESULTADO: os testes continuam falhando; nenhum arquivo foi alterado.' };
  const second = await run();
  const text = `RESULTADO: depois da alteração em ${changed.join(', ')}, os testes ${second.passed ? 'passaram' : 'ainda falham'} (${test}).${second.passed ? '' : `\n${second.output.slice(-1500)}`}`;
  return { passed: second.passed, text };
}
