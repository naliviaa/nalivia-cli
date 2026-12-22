import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { redact } from '../src/logging/audit.js';
import { classifyCommand, splitCommand } from '../src/permissions/commands.js';
import { Workspace } from '../src/permissions/paths.js';
import { Permissions } from '../src/permissions/permissions.js';
import { tempDir } from './helpers.js';

const level = (command) => classifyCommand(splitCommand(command)).level;

test('separa argumentos com aspas', () => {
  assert.deepEqual(splitCommand('npm test -- --grep "faz login" \'\''), ['npm', 'test', '--', '--grep', 'faz login', '']);
});
for (const bad of ['a | b', 'a && b', 'a; b', 'a > b', 'a $(b)', 'a `b`', 'a\nb', 'a "b', ' ']) {
  test(`recusa sintaxe de shell: ${JSON.stringify(bad)}`, () => assert.throws(() => splitCommand(bad)));
}
for (const [command, expected] of [
  ['sudo ls', 'block'], ['/usr/bin/sudo ls', 'block'], ['mkfs.ext4 /dev/sda', 'block'], ['rm -rf /', 'block'], ['rm -rf ~', 'block'],
  ['rm -rf ../x', 'block'], ['rm -rf .', 'block'], ['rm a.txt', 'danger'], ['bash -c ls', 'danger'], ['node -e 1', 'danger'], ['node -pe 1', 'danger'],
  ['git push', 'danger'], ['git -C . reset --hard', 'danger'], ['npm install x', 'danger'], ['npm test', 'ask'], ['git status', 'ask'], ['node app.js', 'ask'],
]) test(`${command} → ${expected}`, () => assert.equal(level(command), expected));

test('fora do projeto exige autorização', (t) => {
  const base = tempDir(t);
  const root = path.join(base, 'app');
  fs.mkdirSync(root);
  fs.mkdirSync(path.join(base, 'app-outro'));
  const ws = new Workspace(root);
  assert.equal(ws.resolve('src/novo.js'), path.join(root, 'src', 'novo.js'));
  assert.equal(ws.resolve('..nome'), path.join(root, '..nome'));
  for (const bad of ['..', '../app-outro/x', path.join(base, 'x')]) {
    assert.equal(ws.readAccess(ws.resolve(bad)).level, 'ask', bad);
    assert.equal(ws.writeAccess(ws.resolve(bad)).level, 'ask', bad);
  }
  assert.equal(ws.readAccess(ws.resolve('a.js')).level, 'read');
  assert.equal(ws.resolve('~/x-inexistente'), path.join(fs.realpathSync(os.homedir()), 'x-inexistente'));
});
test('arquivos de sistema, de senhas e da própria nalivia têm proteção extra', { skip: process.platform === 'win32' }, (t) => {
  const base = tempDir(t);
  for (const dir of ['app', 'dados']) fs.mkdirSync(path.join(base, dir));
  const ws = new Workspace(path.join(base, 'app'), [], [path.join(base, 'dados')]);
  const write = (p) => ws.writeAccess(ws.resolve(p)).level;
  assert.equal(write('../dados/config.json'), 'block');
  assert.equal(write('../outro/.git/config'), 'block');
  assert.equal(write('/proc/x'), 'block');
  for (const p of ['/etc/hosts', '~/.bashrc', '~/.ssh/config']) assert.equal(write(p), 'danger', p);
  assert.equal(ws.readAccess(ws.resolve('~/.ssh/config')).level, 'danger');
});
test('link simbólico não serve para escapar', { skip: process.platform === 'win32' }, (t) => {
  const base = tempDir(t);
  const root = path.join(base, 'app');
  fs.mkdirSync(root);
  fs.symlinkSync(base, path.join(root, 'fuga'));
  fs.symlinkSync(path.join(base, 'inexistente'), path.join(root, 'quebrado'));
  const ws = new Workspace(root);
  assert.equal(ws.readAccess(ws.resolve('fuga/x')).level, 'ask');
  assert.equal(ws.resolve('fuga/x'), path.join(base, 'x'));
  assert.throws(() => ws.resolve('quebrado'), /quebrado/);
});
test('reconhece arquivos sensíveis', (t) => {
  const ws = new Workspace(tempDir(t));
  for (const name of ['.env', '.env.local', '.ssh/config', 'certs/a.pem', '.npmrc']) assert.ok(ws.isSensitive(ws.resolve(name)), name);
  for (const name of ['.env.example', 'src/env.js']) assert.ok(!ws.isSensitive(ws.resolve(name)), name);
  assert.ok(ws.isGitInternal(ws.resolve('.git/hooks/pre-commit')));
});

const audit = { write() {} };
test('sem terminal, só leitura é permitida', async () => {
  const p = new Permissions({ audit });
  assert.equal((await p.authorize('x', { level: 'read' })).allowed, true);
  assert.equal((await p.authorize('x', { level: 'ask' })).allowed, false);
});
test('"sempre" vale só para a mesma ação e nunca para perigosas', async () => {
  let asked = 0;
  const p = new Permissions({ audit, confirm: async () => { asked += 1; return 'always'; } });
  await p.authorize('cmd', { level: 'ask', key: 'npm test' });
  await p.authorize('cmd', { level: 'ask', key: 'npm test' });
  assert.equal(asked, 1);
  await p.authorize('cmd', { level: 'ask', key: 'npm run x' });
  assert.equal(asked, 2);
  assert.equal((await p.authorize('cmd', { level: 'danger', key: 'rm a' })).allowed, false);
});
test('bloqueado nem chega a perguntar', async () => {
  const p = new Permissions({ audit, confirm: () => assert.fail('não deveria perguntar') });
  assert.equal((await p.authorize('cmd', { level: 'block' })).allowed, false);
});
test('esconde segredos no registro', () => {
  const text = redact(`token=abc123 https://ana:s3nha@site.com ghp_${'a'.repeat(30)}`);
  for (const secret of ['abc123', 's3nha', 'ghp_']) assert.ok(!text.includes(secret));
});
