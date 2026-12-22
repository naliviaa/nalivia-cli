import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { auditText } from '../src/tools/audit.js';
import { nameScore } from '../src/tools/files.js';
import { setup } from './helpers.js';

const vulnerable = '#include <stdio.h>\nint main(void) {\n  char b[8];\n  gets(b);\n  return 0;\n}\n';
function zipProject(t) {
  const s = setup(t);
  fs.writeFileSync(path.join(s.project, 'codigo-main.zip'), zipSync({
    'codigo-main/bin/a.c': strToU8(vulnerable), 'codigo-main/bin/b.c': [strToU8('int x;\n'), { level: 0 }], 'codigo-main/LEIA.md': strToU8('olá'),
  }));
  const run = async (name, args) => (await s.app.registry.execute(name, args)).content;
  return { ...s, run };
}

test('lê, lista e pesquisa dentro do zip, mesmo sem escrever ".zip"', async (t) => {
  const { run } = zipProject(t);
  assert.match(await run('list_files', { path: 'codigo-main.zip', depth: 1 }), /3 itens\):\ncodigo-main\/$/);
  assert.match(await run('list_files', { path: 'codigo-main/bin' }), /bin\/a\.c/);
  assert.match(await run('read_file', { path: 'codigo-main.zip/codigo-main/bin/b.c' }), /1\tint x;/);
  assert.match(await run('read_file', { path: 'codigo-main/bin/a.c', start: 4, lines: 1 }), /4\t {2}gets/);
  assert.match(await run('search_text', { path: 'codigo-main', text: 'GETS' }), /a\.c:4: gets\(b\);/);
  assert.match(await run('read_file', { path: 'codigo-main.zip/nada.c' }), /não está dentro/);
});
test('caminho inexistente deixa claro que nada foi pesquisado', async (t) => {
  const { run } = zipProject(t);
  assert.match(await run('search_text', { path: 'inventado', text: 'x' }), /NADA foi pesquisado/);
});
test('auditoria aponta arquivo e linha e salva relatório', async (t) => {
  const { app, run } = zipProject(t);
  const text = await run('audit_code', { path: 'codigo-main.zip' });
  assert.match(text, /2 arquivos analisados; 1 trechos SUSPEITOS/);
  assert.match(text, /bin\/a\.c:4 — gets/);
  assert.match(fs.readFileSync(app.ctx.audits[0].report, 'utf8'), /não vulnerabilidades confirmadas/);
});
for (const [name, code, count] of [
  ['a.c', 'strcpy(d, origem);', 1], ['a.c', 'strcpy(d, "fixo");', 0], ['a.c', '// gets(b)', 0], ['a.c', 'fgets(b, 8, f);', 0],
  ['a.c', 'printf(msg);', 1], ['a.c', 'printf("%s", msg);', 0], ['a.c', 'syslog(LOG_ERR, msg);', 1], ['a.c', 'syslog(LOG_ERR, "%s", msg);', 0],
  ['a.c', '#define gets(x) ngets((x), 0)', 0], ['a.c', 'printf(__VA_ARGS__);', 0], ['a.c', '#define M "-----BEGIN PRIVATE KEY-----"', 0],
  ['a.pem.c', `-----BEGIN PRIVATE KEY-----\n${'A'.repeat(64)}`, 1],
  ['a.js', 'db.query(`select ${id}`)', 1], ['a.js', 'db.query("select ?", [id])', 0], ['a.js', 'el.innerHTML = "";', 0],
  ['a.py', 'subprocess.run(c, shell=True)', 1], ['a.py', 'yaml.load(f, Loader=yaml.SafeLoader)', 0],
]) test(`auditoria: ${code.slice(0, 60)} → ${count}`, () => assert.equal(auditText(name, code).length, count));
test('auditoria não copia a senha encontrada', () => {
  const [f] = auditText('a.js', 'const password = "supersecreta1";');
  assert.ok(f && !JSON.stringify(f).includes('supersecreta1'));
});
test('localiza por nome aproximado', async (t) => {
  for (const q of ['freebsd', 'freebsb.zip', 'arquivo zip do FreeBSD']) assert.ok(nameScore(q, 'freebsd-src-main.zip') > 0, q);
  assert.equal(nameScore('freebsd.zip', 'outra-coisa.zip'), 0);
  const { run } = zipProject(t);
  assert.match(await run('find_files', { name: 'codgo', folder: '.' }), /codigo-main\.zip/);
});
