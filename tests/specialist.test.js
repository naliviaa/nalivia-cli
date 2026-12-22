import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { detectSpecialist } from '../src/agent/specialist.js';
import { auditTarget, pathInText } from '../src/agent/target.js';
import { unverifiedNote } from '../src/cli/ui.js';
import { call, setup } from './helpers.js';

for (const [input, expected] of [
  ['quero que voce procure vunerabilidades, voce', 'segurança'], ['quero que voce aja como um tecnico e procure erros, ou brechas', 'segurança'],
  ['analise meus testes do Playwright', 'testes'], ['qual o anime mais pesquisado de 2025', 'pesquisa'], ['leia contrato.pdf', 'documentos'], ['oi, tudo bem?', undefined],
]) test(`reconhece: ${input}`, () => assert.equal(detectSpecialist(input)?.name, expected));

test('tenta de novo sozinha quando a ferramenta falha', async (t) => {
  const { app, llm } = setup(t, { replies: [call('read_file', { path: 'x.js' }), { content: 'não achei' }, call('list_files', {}), { content: 'achei' }] });
  const r = await app.agent.run('leia x');
  assert.equal(r.answer, 'achei');
  assert.match(llm.requests[2].messages.at(-1).content, /NÃO foi feita/);
});
test('não insiste depois de uma recusa', async (t) => {
  const { app, llm } = setup(t, { confirm: async () => 'no', replies: [call('write_file', { path: 'x', content: 'y' }), { content: 'ok, não fiz' }] });
  await app.agent.run('crie x');
  assert.equal(llm.requests.length, 2);
});
test('tem limite de insistência e guarda a pergunta original', async (t) => {
  const { app, llm } = setup(t, { replies: Array.from({ length: 9 }, (_, i) => (i ? { content: 'desisto' } : call('read_file', { path: 'x.js' }))) });
  await app.agent.run('procure brechas');
  assert.equal(llm.requests.length, 4);
  assert.equal(app.agent.messages[0].content, 'procure brechas');
});
test('exige abrir uma página depois de pesquisar', async (t) => {
  const { app, llm } = setup(t, { replies: [call('list_files', {}), { content: 'foi X' }, { content: 'não encontrei' }] });
  app.registry.tools.get('list_files');
  const execute = app.registry.execute.bind(app.registry);
  app.registry.execute = async (...args) => { app.ctx.sources.addFound([{ url: 'https://a.com', title: 'a' }]); return execute(...args); };
  llm.chat = ((chat) => async (r) => { const x = await chat(r); for (const c of x.message.tool_calls ?? []) c.function.name = 'web_search'; return x; })(llm.chat);
  app.registry.tools.set('web_search', { ...app.registry.tools.get('list_files'), name: 'web_search' });
  assert.equal((await app.agent.run('pesquise')).answer, 'não encontrei');
});
test('lembra o arquivo da conversa e começa a auditoria por ele', async (t) => {
  const { app, project, base, llm } = setup(t, { confirm: async () => 'yes', replies: [call('read_file', { path: 'a.js' }), { content: 'li' }, { content: 'relatório' }] });
  fs.writeFileSync(path.join(project, 'a.js'), 'eval(entrada)');
  await app.agent.run('leia a.js');
  await app.agent.run('quero que voce aja como um tecnico e procure erros, ou brechas');
  assert.match(llm.requests.at(-1).messages.at(-1).content, /a\.js:1 — execução de código/);
  // caminho com espaço no meio, como a usuária digitou
  fs.mkdirSync(path.join(base, 'Downloads'));
  fs.writeFileSync(path.join(base, 'Downloads', 'b.js'), 'x');
  assert.equal(pathInText(app.ctx.workspace, `leia o arquivo ${base}/Downloads/ b.js e encontre erros`), `${base}/Downloads/b.js`);
  assert.equal(auditTarget('o que é uma brecha?', app.ctx), null);
});
test('marca como não confirmada a resposta sem página lida', () => {
  assert.match(unverifiedNote(true, { opened: new Map() }), /NÃO CONFIRMADO/);
  assert.equal(unverifiedNote(true, { opened: new Map([['u', 't']]) }), '');
  assert.equal(unverifiedNote(false, { opened: new Map() }), '');
});
