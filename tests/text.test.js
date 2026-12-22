import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { readLines } from '../src/tools/text.js';
import { setup, tempDir } from './helpers.js';

test('lê e pesquisa arquivo maior que 1 MB, em qualquer parte', async (t) => {
  const { app, project } = setup(t);
  const lines = Array.from({ length: 100_000 }, (_, i) => `linha ${i + 1} com acentuação é ç ã`);
  lines[89_999] = 'AGULHA aqui';
  fs.writeFileSync(path.join(project, 'grande.txt'), lines.join('\r\n'));
  assert.ok(fs.statSync(path.join(project, 'grande.txt')).size > 3_000_000);
  const run = async (name, args) => (await app.registry.execute(name, args)).content;
  assert.match(await run('read_file', { path: 'grande.txt', start: 90_000, lines: 1 }), /\n90000\tAGULHA aqui\n… .*start=90001/);
  assert.match(await run('read_file', { path: 'grande.txt', start: 100_000 }), /\n100000\tlinha 100000 com acentuação é ç ã$/);
  assert.match(await run('search_text', { text: 'agulha' }), /^grande\.txt:90000: AGULHA aqui$/);
});
test('continuação informa exatamente a próxima linha, sem pular nenhuma', async (t) => {
  const { app, project } = setup(t);
  fs.writeFileSync(path.join(project, 'a.txt'), Array.from({ length: 200 }, (_, i) => `${i + 1}-${'x'.repeat(300)}`).join('\n'));
  const seen = [];
  for (let start = 1; start;) {
    const { content } = await app.registry.execute('read_file', { path: 'a.txt', start });
    seen.push(...[...content.matchAll(/^(\d+)\t/gm)].map((m) => Number(m[1])));
    start = Number(/start=(\d+)/.exec(content)?.[1]);
  }
  assert.deepEqual(seen, Array.from({ length: 200 }, (_, i) => i + 1));
});
test('linha gigante sai em pedaços e binário é recusado', async (t) => {
  const dir = tempDir(t);
  fs.writeFileSync(path.join(dir, 'a'), `${'é'.repeat(3_000_000)}\nfim`);
  let size = 0;
  let last;
  for await (const piece of readLines(path.join(dir, 'a'))) { size += piece.text.length; last = piece; }
  assert.equal(size, 3_000_003);
  assert.deepEqual(last, { number: 2, text: 'fim' });
  fs.writeFileSync(path.join(dir, 'b'), Buffer.from([1, 0, 2]));
  await assert.rejects(async () => { for await (const _ of readLines(path.join(dir, 'b'))); }, /binário/);
});
