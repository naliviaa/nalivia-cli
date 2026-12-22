import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { runProcess } from '../src/tools/command.js';
import { undoLast } from '../src/tools/files.js';
import { setup } from './helpers.js';

test('edita com autorização, guarda cópia e desfaz', async (t) => {
  let plan;
  const { app, project } = setup(t, { confirm: async (p) => { plan = p; return 'yes'; } });
  const file = path.join(project, 'a.js');
  fs.writeFileSync(file, 'const a = 1;\r\nconst b = 2;\r\n');
  const r = await app.registry.execute('edit_file', { path: 'a.js', old_text: 'const a = 1;\nconst b', new_text: 'const a = "$&";\nconst b' });
  assert.ok(r.ok, r.content);
  assert.match(plan.detail, /\+const a = "\$&";/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'const a = "$&";\r\nconst b = 2;\r\n');
  undoLast(app.ctx);
  assert.equal(fs.readFileSync(file, 'utf8'), 'const a = 1;\r\nconst b = 2;\r\n');
});
test('recusa não altera nada', async (t) => {
  const { app, project } = setup(t, { confirm: async () => 'no' });
  const r = await app.registry.execute('write_file', { path: 'novo.js', content: 'x' });
  assert.ok(r.denied);
  assert.equal(fs.existsSync(path.join(project, 'novo.js')), false);
});
test('não grava se o arquivo mudou durante a autorização', async (t) => {
  const s = setup(t, { confirm: async () => { fs.writeFileSync(path.join(s.project, 'a.txt'), 'da usuária'); return 'yes'; } });
  fs.writeFileSync(path.join(s.project, 'a.txt'), 'antigo');
  const r = await s.app.registry.execute('write_file', { path: 'a.txt', content: 'da IA' });
  assert.match(r.content, /mudou depois/);
  assert.equal(fs.readFileSync(path.join(s.project, 'a.txt'), 'utf8'), 'da usuária');
});
test('desfazer não apaga mudanças posteriores', async (t) => {
  const { app, project } = setup(t, { confirm: async () => 'yes' });
  await app.registry.execute('write_file', { path: 'a.txt', content: 'IA' });
  fs.writeFileSync(path.join(project, 'a.txt'), 'IA + usuária');
  assert.throws(() => undoLast(app.ctx), /mudou depois/);
});
test('trecho repetido é recusado', async (t) => {
  const { app, project } = setup(t, { confirm: async () => 'yes' });
  fs.writeFileSync(path.join(project, 'a.txt'), 'x x');
  assert.match((await app.registry.execute('edit_file', { path: 'a.txt', old_text: 'x', new_text: 'y' })).content, /2 vezes/);
});
test('leitura fora do projeto e de .env é negada', async (t) => {
  const { app, project } = setup(t);
  fs.writeFileSync(path.join(project, '.env'), 'SENHA=segredo');
  assert.match((await app.registry.execute('read_file', { path: '../home/config.json' })).content, /Acesso negado/);
  const r = await app.registry.execute('read_file', { path: '.env' });
  assert.ok(r.denied);
  for (const [name, args] of [['list_files', {}], ['search_text', { text: 'segredo' }]]) {
    assert.doesNotMatch((await app.registry.execute(name, args)).content, /\.env/);
  }
});
test('gravar dentro de .git é bloqueado', async (t) => {
  const { app } = setup(t, { confirm: async () => 'yes' });
  assert.ok((await app.registry.execute('write_file', { path: '.git/hooks/x', content: 'x' })).denied);
});
test('argumentos inválidos voltam como erro explicado', async (t) => {
  const { app } = setup(t);
  assert.match((await app.registry.execute('read_file', {})).content, /Argumentos inválidos/);
  assert.match((await app.registry.execute('nada', {})).content, /inexistente/);
});
test('executa comando, devolve código e não repassa segredos', async (t) => {
  process.env.TESTE_TOKEN = 'segredo';
  t.after(() => delete process.env.TESTE_TOKEN);
  const { app, project } = setup(t, { confirm: async () => 'yes' });
  fs.writeFileSync(path.join(project, 'a.js'), 'console.log(process.env.TESTE_TOKEN); process.exit(3)');
  const r = await app.registry.execute('run_command', { command: 'node a.js' });
  assert.match(r.content, /código de saída: 3\nundefined/);
});
test('comando demorado é interrompido', async () => {
  const start = Date.now();
  const r = await runProcess([process.execPath, '-e', 'setInterval(()=>{},1000)'], { cwd: process.cwd(), timeoutMs: 300 });
  assert.equal(r.ended, 'timeout');
  assert.ok(Date.now() - start < 5000);
});
