import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { parseTextToolCall } from '../src/agent/agent.js';
import { estimateTokens, fitContext } from '../src/agent/context.js';
import { diagnoseTests } from '../src/cli/diagnose.js';
import { falseClaimNote } from '../src/cli/ui.js';
import { parseConfig } from '../src/config/config.js';
import { readNdjson } from '../src/llm/ollama.js';
import { call, setup } from './helpers.js';

test('usa a ferramenta e devolve o resultado ao modelo', async (t) => {
  const { app, project, llm } = setup(t, { replies: [call('read_file', { path: 'a.txt' }), { content: 'pronto' }] });
  fs.writeFileSync(path.join(project, 'a.txt'), 'conteúdo');
  const r = await app.agent.run('leia');
  assert.equal(r.answer, 'pronto');
  assert.match(llm.requests[1].messages.at(-1).content, /1\tconteúdo/);
  assert.equal(app.agent.messages.length, 4);
});
test('interrompe um modelo preso em repetição', async (t) => {
  const { app, llm } = setup(t, { replies: Array.from({ length: 40 }, () => call('list_files', {})) });
  await app.agent.run('x');
  assert.ok(llm.requests.length <= 7, `${llm.requests.length} chamadas`);
  assert.deepEqual(llm.requests.at(-1).tools, []);
});
test('respeita o limite de passos', async (t) => {
  const { app, llm } = setup(t, { replies: Array.from({ length: 40 }, (_, i) => call('search_text', { text: `t${i}` })) });
  await app.agent.run('x');
  assert.equal(llm.requests.length, app.config.maxSteps + 1);
});
test('modo chat não oferece ferramentas', async (t) => {
  const { app, llm } = setup(t, { replies: [{ content: 'oi' }] });
  app.agent.useTools = false;
  await app.agent.run('oi');
  assert.deepEqual(llm.requests[0].tools, []);
});
test('só aceita chamada em texto quando ela é a mensagem inteira', () => {
  const json = '{"name":"read_file","arguments":{"path":"a"}}';
  assert.equal(parseTextToolCall(`<tool_call>${json}</tool_call>`, ['read_file'])[0].function.name, 'read_file');
  assert.equal(parseTextToolCall(`Exemplo: ${json}`, ['read_file']), null);
  assert.equal(parseTextToolCall(json, ['outra']), null);
});
test('contexto longo é reduzido mantendo a última pergunta', () => {
  const old = [{ role: 'user', content: 'antiga'.repeat(500) }, { role: 'assistant', content: 'r' }];
  const now = [{ role: 'user', content: 'atual' }, ...Array.from({ length: 6 }, () => [{ role: 'assistant', content: '', tool_calls: [] }, { role: 'tool', content: 'z'.repeat(6000) }]).flat()];
  const messages = [...old, ...now];
  const fitted = fitContext(messages, 3000);
  assert.equal(fitted[0].content, 'atual');
  assert.ok(estimateTokens(fitted) <= 3000);
  assert.equal(messages.at(-1).content.length, 6000, 'o original não muda');
});
test('/testes corrige e confirma pelo código de saída', async (t) => {
  const { app, project } = setup(t, {
    confirm: async () => 'yes',
    replies: [call('edit_file', { path: 'soma.js', old_text: 'a - b', new_text: 'a + b' }), { content: 'corrigi' }],
  });
  fs.writeFileSync(path.join(project, 'soma.js'), 'export const soma = (a, b) => a - b;');
  fs.writeFileSync(path.join(project, 't.js'), "import { soma } from './soma.js'; process.exit(soma(1, 2) === 3 ? 0 : 1);");
  fs.writeFileSync(path.join(project, 'package.json'), '{"type":"module"}');
  const r = await diagnoseTests(app, { command: 'node t.js', say() {}, runTurn: (i) => app.agent.run(i) });
  assert.equal(r.passed, true);
  assert.match(r.text, /soma\.js/);
});
test('NDJSON partido no meio de linha e de acento', async () => {
  const bytes = Buffer.from('{"a":"é"}\n{"b":2}');
  const parts = [];
  for await (const p of readNdjson([bytes.subarray(0, 7), bytes.subarray(7, 13), bytes.subarray(13)])) parts.push(p);
  assert.deepEqual(parts, [{ a: 'é' }, { b: 2 }]);
});
test('modelos em nuvem são recusados', () => assert.throws(() => parseConfig({ model: 'qwen3.5:cloud' }), /cloud/));
test('/testes exige confirmação forte e avisa quando o modelo altera um teste', async (t) => {
  const levels = [];
  const { app, project } = setup(t, {
    confirm: async (p) => { levels.push(p.level); return 'yes'; },
    replies: [call('write_file', { path: 'tests/a.test.js', content: 'process.exit(0)' }), { content: 'pronto' }],
  });
  fs.mkdirSync(path.join(project, 'tests'));
  fs.writeFileSync(path.join(project, 'tests', 'a.test.js'), 'process.exit(1)');
  const r = await diagnoseTests(app, { command: 'node tests/a.test.js', say() {}, runTurn: (i) => app.agent.run(i) });
  assert.ok(levels.includes('danger'));
  assert.match(r.text, /ATENÇÃO: um teste foi alterado/);
  assert.equal(app.ctx.guardTests, false);
});
test('caminho errado: usa o único arquivo de mesmo nome ou sugere', async (t) => {
  const { app, project } = setup(t);
  for (const dir of ['src', 'lib']) fs.mkdirSync(path.join(project, dir));
  fs.writeFileSync(path.join(project, 'src', 'a.js'), 'achei');
  const read = async (file) => (await app.registry.execute('read_file', { path: file })).content;
  assert.match(await read('x/a.js'), /^src.a\.js\n1\tachei/);
  fs.writeFileSync(path.join(project, 'lib', 'a.js'), '');
  assert.match(await read('x/a.js'), /Você quis dizer/);
  fs.writeFileSync(path.join(project, '.env'), 'x');
  assert.match(await read('src/.env'), /não encontrado/);
});
test('avisa quando o modelo diz que alterou algo e não alterou', () => {
  assert.match(falseClaimNote('**Correção aplicada:** ...', 0), /nenhum arquivo/);
  assert.equal(falseClaimNote('Corrigi o arquivo', 1), '');
  assert.equal(falseClaimNote('O arquivo soma dois números', 0), '');
});
