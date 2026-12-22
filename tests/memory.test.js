import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { Memory } from '../src/memory/store.js';
import { tempDir } from './helpers.js';

test('persiste, isola por projeto, busca sem acento e apaga', (t) => {
  const file = path.join(tempDir(t), 'm.db');
  let m = new Memory(file);
  const id = m.createConversation('/a', 'Título');
  m.addMessages(id, [{ role: 'user', content: 'configuração do servidor xyzzy' }, { role: 'assistant', content: 'ok' }]);
  const fact = m.addFact('/a', 'Usamos PostgreSQL');
  m.close();

  m = new Memory(file);
  assert.equal(m.getMessages(id, '/a').length, 2);
  assert.equal(m.getMessages(id, '/b'), null);
  assert.equal(m.search('/a', 'configuracao')[0].id, id);
  assert.equal(m.search('/a', 'postgresql')[0].id, fact);
  assert.deepEqual(m.search('/b', 'postgresql configuracao'), []);
  assert.deepEqual(m.search('/a', '" OR * ('), []);
  assert.equal(m.deleteConversation(id, '/b'), false);
  assert.equal(m.deleteConversation(id, '/a'), true);
  assert.equal(m.deleteFact(fact, '/a'), true);
  assert.deepEqual(m.search('/a', 'configuracao postgresql'), []);
  m.addFact('/a', 'plugh');
  m.clearAll();
  assert.deepEqual(m.listFacts('/a'), []);
  m.close();
  const raw = fs.readFileSync(file, 'latin1');
  assert.ok(!raw.includes('xyzzy') && !raw.includes('plugh'), 'nada pode sobrar no arquivo');
});
