import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { assertPublicUrl, httpGet, isPublicAddress } from '../src/web/http.js';
import { htmlToText, pickRelevant } from '../src/web/page.js';
import { matchDocs, webSearch } from '../src/web/search.js';
import { Sources } from '../src/web/sources.js';

test('endereços internos são bloqueados', async () => {
  for (const ip of ['127.0.0.1', '10.1.1.1', '192.168.0.1', '169.254.169.254', '::1', 'fd00::1', '::ffff:127.0.0.1', '2002:7f00:1::']) assert.equal(isPublicAddress(ip), false, ip);
  for (const ip of ['8.8.8.8', '2606:4700::1111']) assert.equal(isPublicAddress(ip), true, ip);
  for (const url of ['file:///etc/passwd', 'http://127.1/', 'http://[::1]/', 'http://a:b@site.com/']) assert.throws(() => assertPublicUrl(url), undefined, url);
  const server = http.createServer((_q, s) => s.end('interno')).listen(0, '127.0.0.1');
  await new Promise((r) => { server.once('listening', r); });
  await assert.rejects(httpGet(`http://localhost:${server.address().port}/`), /interno bloqueado/);
  server.close();
});
test('extrai o texto e ignora scripts', () => {
  const { title, text } = htmlToText('<html><head><title>T</title></head><body><script>ruim()</script><p>Olá</p><p>mundo</p></body></html>');
  assert.equal(title, 'T');
  assert.match(text, /Olá\s+mundo/);
  assert.doesNotMatch(text, /ruim/);
});
test('escolhe os trechos ligados à pergunta', () => {
  const text = [...Array(50)].map((_, i) => (i === 40 ? 'o timeout padrão é 30s' : `parágrafo qualquer ${i}`)).join('\n');
  assert.match(pickRelevant(text, 'timeout padrão', 200), /30s/);
});
test('falha de uma fonte não derruba a pesquisa', async () => {
  const get = async (url) => {
    if (url.includes('github')) throw new Error('fora do ar');
    if (url.includes('mozilla')) return { documents: [{ title: 'Fetch', mdn_url: '/x', summary: 's' }] };
    if (url.includes('wikipedia')) return { query: { search: [] } };
    return { items: [] };
  };
  const { results, errors } = await webSearch('fetch', { get });
  assert.deepEqual(results.map((r) => r.url), ['https://developer.mozilla.org/x']);
  assert.match(errors[0], /github: fora do ar/);
});
test('fontes só contêm o que foi consultado', () => {
  const s = new Sources();
  s.addFromUser('veja https://a.com/x#topo');
  assert.ok(s.isKnown('https://a.com/x'));
  assert.ok(!s.isKnown('https://a.com/y'));
  assert.equal(s.opened.size, 0);
});
test('encontra a página certa no índice da documentação oficial', () => {
  const xml = '<loc>https://d.dev/docs/intro</loc><loc>https://d.dev/docs/test-timeouts</loc><loc>https://d.dev/java/docs/test-timeouts</loc><loc>https://outro.com/timeout</loc>';
  assert.deepEqual(matchDocs(xml, 'https://d.dev/sitemap.xml', 'test timeout', /java/).map((r) => r.url), ['https://d.dev/docs/test-timeouts']);
});
