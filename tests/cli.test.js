import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import pkg from '../package.json' with { type: 'json' };
import { sanitize } from '../src/cli/ui.js';

const bin = path.join(import.meta.dirname, '..', 'bin', 'nalivia.js');
const run = (...args) => spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8', input: '' });

test('--version mostra a versão do package.json', () => {
  const r = run('--version');
  assert.equal(r.stdout.trim(), pkg.version);
  assert.equal(r.status, 0);
});
test('--help mostra o uso', () => {
  const r = run('--help');
  assert.match(r.stdout, /Uso:/);
  assert.equal(r.status, 0);
});
test('opção desconhecida termina com erro 1', () => {
  const r = run('--banana');
  assert.match(r.stderr, /banana/);
  assert.equal(r.status, 1);
});
test('sem terminal interativo explica o que fazer', () => {
  const r = run();
  assert.match(r.stderr, /-p/);
  assert.equal(r.status, 1);
});
test('remove sequências que poderiam falsificar a tela', () => {
  assert.equal(sanitize('a\u001b[2Kb\r\u202ec\n'), 'a[2Kbc\n');
});
