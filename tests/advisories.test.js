import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pathInText, quoteFromPage, siteRequest } from '../src/agent/target.js';
import { checkFreebsd, choosePatch, describeOfficial, parsePatch, parsePolicy, patchStatus } from '../src/tools/advisories.js';
import { auditText } from '../src/tools/audit.js';
import { rankLinks, readSection } from '../src/web/site.js';
import { setup } from './helpers.js';

const patch = '--- sys/a.c.orig\n+++ sys/a.c\n@@ -1,3 +1,3 @@\n int f(void)\n {\n-\treturn old(1);\n+\treturn safe(1);\n }\n';
const oldCode = 'int f(void)\n{\n\treturn old(1);\n}\n';
const policyHtml = `<html><body><ol><li><p>Is it a privilege escalation vulnerability?</p></li><li><p>Is it a Denial of Service vulnerability?</p></li></ol>
<table><tr><th>Branch</th><th>Release</th><th>Release Date</th><th>Expected EoL</th></tr><tr><td><p>releng/15.1</p></td><td><p>15.1-RELEASE</p></td><td><p>June 16, 2026</p></td><td><p>March 31, 2027</p></td></tr></table></body></html>`;

test('diz se a correção oficial está no código', () => {
  const status = (code) => patchStatus(parsePatch(patch), () => code).status;
  assert.equal(status(oldCode), 'ausente');
  assert.equal(status(oldCode.replace('old', 'safe').replaceAll('\t', '    ')), 'corrigida');
  assert.equal(status('int outra;'), 'inconclusiva');
  assert.equal(status(null), 'inconclusiva');
});
test('usa o patch da versão do código ou o mais novo', () => {
  const list = ['x-14.patch', 'x-15.2.patch', 'x-15.1.patch'].map((n) => `https://s/${n}`);
  assert.match(choosePatch(list, 14), /14\.patch/);
  assert.match(choosePatch(list, 16), /15\.2/);
});
test('lê do site o critério de falha e o fim do suporte', () => {
  const policy = parsePolicy(policyHtml);
  assert.deepEqual(policy.criteria, ['escalada de privilégio', 'negação de serviço']);
  assert.deepEqual(policy.supported, [{ release: '15.1', eol: 'March 31, 2027' }]);
});
test('verificação completa com avisos e patches', async () => {
  const url = 'https://www.freebsd.org/security/advisories/FreeBSD-SA-26:01.a.asc';
  const pages = {
    'https://www.freebsd.org/security/advisories/': `<a href="${url}">`,
    'https://www.freebsd.org/security/': policyHtml,
    [url]: 'Topic:          Kernel panic\nAnnounced:      2026-01-01\nCVE Name:       CVE-1\nfetch https://security.FreeBSD.org/patches/SA-26:01/a.patch\n',
    'https://security.FreeBSD.org/patches/SA-26:01/a.patch': patch,
  };
  const code = { 'sys/conf/newvers.sh': 'REVISION="15.1"\nBRANCH="RELEASE"\n', 'sys/a.c': oldCode };
  const text = describeOfficial(await checkFreebsd((n) => code[n] ?? null, { get: async (u) => ({ text: pages[u] }) })).join('\n');
  assert.match(text, /1 SEM a correção/);
  assert.match(text, /CVE-1.*Kernel panic \[negação de serviço\].*sys\/a\.c/);
  assert.match(text, /15\.1 com suporte até March 31, 2027/);
  assert.equal(await checkFreebsd(() => null), null);
});
for (const [title, code, label] of [
  ['tamanho conferido', 'fn = argv[1];\np = malloc(strlen(fn) + 5);\nsprintf(p, "__%s__", fn);', /falso alarme/],
  ['dado de fora', 'char b[8];\nfn = argv[1];\nstrcpy(b, fn);', /forte/],
  ['valor fixo', 'static const char m[] = "oi";\nprintf(m);', /falso alarme/],
  ['origem desconhecida', 'strcpy(b, x);', /verificar/],
]) test(`evidência: ${title}`, () => assert.match(auditText('a.c', code).at(-1).label, label));

test('acha a aba do site pelo nome em português', async () => {
  const home = '<html><body><a href="/news">News</a><a href="/sec/">Security Advisories</a><a href="https://fora.com/security">x</a></body></html>';
  assert.equal(rankLinks(home, 'https://p.org/', 'aba de vulnerabilidades')[0].url, 'https://p.org/sec/');
  const pages = await readSection('https://p.org/', 'vulnerabilidades', {}, async (url) => ({ url, text: url.endsWith('/sec/') ? '<html><body><p>avisos</p></body></html>' : home }));
  assert.match(pages[0].text, /avisos/);
});
test('entende pedido de site, trecho colado e caminhos curtos', async (t) => {
  const { app, project, llm } = setup(t, { replies: [{ content: 'é o fim do suporte' }] });
  assert.equal(siteRequest('leia o site do FreeBSD na aba de suporte', app.ctx).site, 'https://www.freebsd.org/');
  assert.equal(siteRequest('leia o site do freebsd na aba de suporte e vulnerabilidades, veja e analise ~/x.zip', app.ctx).section, 'leia o site do freebsd na aba de suporte e vulnerabilidades');
  assert.equal(siteRequest('leia o código', app.ctx), null);
  app.ctx.lastPage = { url: 'https://p.org', title: 'P', text: 'outra\n15.1-RELEASE | March 31, 2027' };
  assert.match(quoteFromPage('March 31, 2027', app.ctx.lastPage), /15\.1-RELEASE/);
  await app.agent.run('March 31, 2027');
  assert.match(llm.requests[0].messages.at(-1).content, /15\.1-RELEASE/);
  fs.mkdirSync(path.join(project, 'lib'));
  fs.writeFileSync(path.join(project, 'lib', 'a.c'), 'um\ndois');
  assert.match((await app.registry.execute('read_file', { path: 'lib/a.c:2' })).content, /2\tdois/);
  assert.equal(pathInText(app.ctx.workspace, 'nada aqui'), null);
});
