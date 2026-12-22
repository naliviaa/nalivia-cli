import assert from 'node:assert/strict';
import test from 'node:test';
import { runSlashCommand } from '../src/cli/commands.js';
import { loadConfig } from '../src/config/config.js';
import { setup } from './helpers.js';

test('histórico, memórias, retomada e exclusão', async (t) => {
  const { app } = setup(t);
  const session = { conversationId: null };
  const run = async (line) => (await runSlashCommand(line, app, session)).text;
  const id = app.memory.createConversation(app.ctx.workspace.root, 'primeira conversa');
  app.memory.addMessages(id, [{ role: 'user', content: 'pergunta' }, { role: 'assistant', content: 'resposta' }]);

  assert.match(await run('/historico'), /primeira conversa/);
  assert.match(await run(`/retomar ${id}`), /resposta/);
  assert.equal(app.agent.messages.length, 2);
  await run('/lembrar usamos Node 26');
  assert.match(await run('/memorias'), /Node 26/);
  assert.match(await run('/buscar node'), /memoria/);
  assert.match(await run('/esquecer 1'), /apagada/);
  assert.match(await run(`/apagar ${id}`), /apagada/);
  assert.equal(session.conversationId, null);
  assert.deepEqual(app.agent.messages, []);
  assert.match(await run('/ajuda'), /testes/);
  assert.match(await run('/acoes'), /Nenhuma/);
  assert.match(await run('/desfazer'), /Nada/);
  await assert.rejects(run('/apagar abc'), /número/);
  await assert.rejects(run('/inexistente'), /desconhecido/);
});
test('troca de modelo só aceita instalados e salva a escolha', async (t) => {
  const { app } = setup(t);
  app.llm.listModels = async () => [{ name: 'outro:1b', size: 1e9 }];
  await assert.rejects(runSlashCommand('/modelo nao:1b', app, {}), /não instalado/);
  await runSlashCommand('/modelo outro:1b', app, {});
  assert.equal(app.config.model, 'outro:1b');
  assert.equal(loadConfig(app.paths.configFile).model, 'outro:1b');
  assert.match((await runSlashCommand('/modelos', app, {})).text, /● outro:1b/);
});
