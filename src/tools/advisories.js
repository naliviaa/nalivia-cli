import { httpGet } from '../web/http.js';
import { htmlToText } from '../web/page.js';

const SECURITY = 'https://www.freebsd.org/security/';
const LIST = 'https://www.freebsd.org/security/advisories/';
const normalize = (line) => line.trim().replace(/\s+/g, ' ');

export function parseAdvisory(text) {
  const field = (name) => new RegExp(`^${name}:[ \\t]*(.+)$`, 'm').exec(text)?.[1].trim() ?? '';
  const impact = /III\.\s+Impact\s+([\s\S]*?)\nIV\./.exec(text)?.[1].replace(/\s+/g, ' ').trim() ?? '';
  return {
    topic: field('Topic'), module: field('Module'), announced: field('Announced'), affects: field('Affects'), cve: field('CVE Name'), impact,
    patches: [...new Set(text.match(/https:\/\/security\.FreeBSD\.org\/patches\/\S+?\.patch(?=\s)/gi) ?? [])],
  };
}

/** Patch da mesma versão principal do código; senão, o da versão mais nova. */
export function choosePatch(patches, major) {
  const version = (url) => Number(/-(\d+(?:\.\d+)?)[^/]*\.patch$/.exec(url)?.[1] ?? 0);
  const sorted = [...patches].sort((a, b) => version(b) - version(a));
  return sorted.find((p) => Math.floor(version(p)) === major) ?? sorted[0];
}

export function parsePatch(text) {
  const files = [];
  let hunk = null;
  for (const line of text.split('\n')) {
    if (line.startsWith('+++ ')) {
      files.push({ name: line.slice(4).split('\t')[0].trim().replace(/^b\//, ''), hunks: [] });
      hunk = null;
    } else if (line.startsWith('@@') && files.length) {
      hunk = { before: [], after: [] };
      files.at(-1).hunks.push(hunk);
    } else if (hunk && /^[ +-]/.test(line) && !line.startsWith('--- ')) {
      const clean = normalize(line.slice(1));
      if (line[0] !== '+') hunk.before.push(clean);
      if (line[0] !== '-') hunk.after.push(clean);
    } else if (hunk && line === '') {
      hunk.before.push('');
      hunk.after.push('');
    }
  }
  return files;
}

/** Compara o código com cada trecho do patch: tem o texto corrigido ou ainda tem o texto antigo? */
export function patchStatus(files, readFile) {
  let fixed = 0;
  let old = 0;
  let unknown = 0;
  const pending = [];
  for (const { name, hunks } of files) {
    if (!/\.(c|h|cc|cpp|S|s|y|l|m|sh)$/.test(name) || /(^|\/)tests?\//.test(name)) continue;
    const content = readFile(name);
    if (content === null) { unknown += hunks.length; continue; }
    const text = `\n${content.split('\n').map(normalize).join('\n')}\n`;
    for (const { before, after } of hunks) {
      const has = (lines) => text.includes(`\n${lines.join('\n').trim()}\n`);
      if (has(after)) fixed += 1;
      else if (has(before)) { old += 1; pending.push(name); }
      else unknown += 1;
    }
  }
  // Só acusa falta quando nenhum trecho corrigido aparece: a versão de desenvolvimento pode ter corrigido de outro jeito.
  const status = old && !fixed ? 'ausente' : fixed && !old && fixed >= unknown ? 'corrigida' : 'inconclusiva';
  return { status, fixed, old, unknown, files: [...new Set(pending)] };
}

export function freebsdVersion(readFile) {
  const text = readFile('sys/conf/newvers.sh');
  const revision = text && /^REVISION="([\d.]+)"/m.exec(text)?.[1];
  if (!revision) return null;
  return { revision, branch: /^BRANCH="?([^"\n]+)/m.exec(text)?.[1] ?? '', major: Math.floor(Number(revision)) };
}

const CRITERIA = [
  [/privilege escalation|elevat|set-(?:user|group|ID)|UID 0|escape/i, 'escalada de privilégio'],
  [/code (?:injection|execution)|command injection/i, 'injeção de código'],
  [/disclosure|data ?leak|information leak/i, 'vazamento de memória ou dados'],
  [/denial of service|panic|crash/i, 'negação de serviço'],
  [/jail/i, 'fuga de jail'],
];
export const classify = (text) => CRITERIA.filter(([re]) => re.test(text)).map(([, name]) => name);

/** O que o próprio site diz que conta como falha, e até quando cada versão tem suporte. */
export function parsePolicy(html) {
  const { text } = htmlToText(html);
  const criteria = [...new Set((text.match(/^Is it an? .+\?$/gm) ?? []).flatMap(classify))];
  const supported = [...text.matchAll(/^\S+ \| ([\d.]+)-RELEASE \| [^|]+ \| ([^|\n]+?)\s*(?:\||$)/gm)].map(([, release, eol]) => ({ release, eol }));
  return { criteria, supported };
}

/** Confere no código as falhas conhecidas mais recentes, usando avisos e patches oficiais. */
export async function checkFreebsd(readFile, { signal, limit = 30, get = httpGet, sources } = {}) {
  const version = freebsdVersion(readFile);
  if (!version) return null;
  const [list, policy] = await Promise.all([
    get(LIST, { signal }),
    get(SECURITY, { signal }).then((page) => parsePolicy(page.text), () => ({ criteria: [], supported: [] })),
  ]);
  signal?.throwIfAborted();
  if (policy.criteria.length) sources?.addOpened(SECURITY, 'FreeBSD Security Information');
  const urls = [...new Set(list.text.match(/https:\/\/www\.freebsd\.org\/security\/advisories\/FreeBSD-SA-[\w:.-]+?\.asc/g) ?? [])].slice(0, limit);
  if (!urls.length) throw new Error('A página de avisos do FreeBSD mudou de formato.');
  sources?.addOpened(LIST, 'FreeBSD Security Advisories');
  const results = new Array(urls.length);
  let next = 0;
  const worker = async () => {
    while (next < urls.length) {
      const index = next++;
      const url = urls[index];
      const id = /FreeBSD-(SA-[\w:.-]+?)\.asc$/.exec(url)[1];
      try {
        const advisory = parseAdvisory((await get(url, { signal })).text);
        const patchUrl = choosePatch(advisory.patches, version.major);
        const check = patchUrl ? patchStatus(parsePatch((await get(patchUrl, { signal })).text), readFile) : { status: 'inconclusiva', files: [] };
        results[index] = { id, url, ...advisory, ...check };
        if (check.status !== 'corrigida') sources?.addOpened(url, `${id}: ${advisory.topic}`);
      } catch (error) {
        signal?.throwIfAborted();
        results[index] = { id, url, topic: '', status: 'erro', error: error.message, files: [] };
      }
    }
  };
  await Promise.all(Array.from({ length: 5 }, worker));
  return { version, results, policy };
}

export function describeOfficial({ version, results, policy }) {
  const by = (status) => results.filter((r) => r.status === status);
  const show = (r) => `${r.id} (${r.cve || 'sem CVE'}, ${r.announced}): ${r.topic}${classify(`${r.topic} ${r.impact ?? ''}`).length ? ` [${classify(`${r.topic} ${r.impact ?? ''}`).join(', ')}]` : ''}${r.files.length ? ` | arquivos: ${r.files.slice(0, 3).join(', ')}` : ''}`;
  const lines = [
    `FreeBSD ${version.revision}-${version.branch}: ${results.length} avisos oficiais mais recentes conferidos com os patches do site.`,
    `${by('corrigida').length} com a correção presente, ${by('ausente').length} SEM a correção, ${by('inconclusiva').length} inconclusivos${by('erro').length ? `, ${by('erro').length} não puderam ser baixados` : ''}.`,
  ];
  if (policy?.criteria.length) lines.unshift(`Critério do site para ser falha de segurança: ${policy.criteria.join('; ')}. Fora disso, o site avalia caso a caso.`);
  if (/CURRENT/.test(version.branch)) lines.push('Esta é a versão de desenvolvimento (CURRENT): segundo o site, não recebe avisos próprios.');
  else if (policy?.supported.length) {
    const own = policy.supported.find((s) => s.release === version.revision);
    lines.push(own ? `Versão ${own.release} com suporte até ${own.eol}.` : `A versão ${version.revision} NÃO aparece na lista de versões com suporte.`);
  }
  if (by('ausente').length) lines.push('SEM a correção (o código antigo do patch ainda está lá):', ...by('ausente').map((r) => `- ${show(r)}`));
  if (by('inconclusiva').length) lines.push('Inconclusivos (o código é diferente do patch; conferir à mão):', ...by('inconclusiva').slice(0, 8).map((r) => `- ${show(r)}`));
  return lines;
}
