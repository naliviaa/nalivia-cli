import fs from 'node:fs';
import path from 'node:path';
import { setImmediate as nextTick } from 'node:timers/promises';
import { z } from 'zod';
import { redact } from '../logging/audit.js';
import { checkFreebsd, describeOfficial } from './advisories.js';
import { assess, criterionFor } from './assess.js';
import { locate, readPlan, walk } from './files.js';
import { findEntry, ZipReader } from './zip.js';

const C = /\.(c|h|cc|cpp|cxx|hpp)$/i;
const JS = /\.(js|mjs|cjs|jsx|ts|tsx|vue)$/i;
const PY = /\.py$/i;
const PHP = /\.(php|phtml)$/i;
const JAVA = /\.(java|kt)$/i;
const ANY = /./;

/** Peso 3: quase sempre perigoso; 2: depende do contexto; 1: ponto de atenção. */
const RULES = [
  [C, 3, 'gets() não limita o tamanho da entrada', /^(?!\s*#\s*define).*(?<![\w.>])gets\s*\(\s*\w/],
  [C, 3, 'texto variável usado como formato', /(?<!\w)(?:printf|(?:v?syslog|fprintf)\s*\(\s*[^,"()]+,)\s*\(?\s*[a-z]\w*(?:->\w+|\.\w+|\[\w+\])*\s*\)\s*;/],
  [C, 2, 'scanf com %s sem limite', /scanf\s*\([^;]*"[^"]*%s/],
  [C, 2, 'comando de shell montado em variável', /(?<![\w.>])(?:system|popen)\s*\(\s*(?!")[a-z_]/],
  [C, 2, 'strcpy/strcat sem limite de tamanho', /(?<![\w.>])str(?:cpy|cat)\s*\(\s*[^,;]+,(?!\s*")[^;]+\)/],
  [C, 2, 'sprintf com %s sem limite de tamanho', /(?<![\w.>])v?sprintf\s*\([^;"]*"[^"]*%s/],
  [C, 2, 'arquivo temporário previsível', /(?<![\w.>])(?:mktemp|tmpnam|tempnam)\s*\(\s*\w/],
  [C, 1, 'checagem com access() antes do uso (condição de corrida)', /(?<![\w.>])access\s*\([^;]*,\s*[FRWX]_OK/],
  [JS, 3, 'execução de código com eval/Function', /(?<![\w.])eval\s*\(\s*(?!['"`])\w|new Function\s*\(/],
  [JS, 3, 'comando de shell montado com variável', /\bexec(?:Sync)?\s*\(\s*(?:`[^`]*\$\{|['"][^'"]*['"]\s*\+)/],
  [JS, 3, 'SQL montado com variável', /\b(?:query|execute|raw)\s*\(\s*(?:`[^`]*\$\{|['"][^'"]*['"]\s*\+)/],
  [JS, 2, 'HTML inserido sem tratamento (XSS)', /\.(?:inner|outer)HTML\s*\+?=\s*(?!\s*['"][^'"]*['"]\s*;?\s*$)|dangerouslySetInnerHTML|v-html=/],
  [JS, 1, 'valor de segurança com Math.random', /(?:token|senha|password|secret|session)\w*\s*[=:].*Math\.random/i],
  [PY, 3, 'execução de código com eval/exec', /(?<![\w.])(?:eval|exec)\s*\(\s*(?!['"])\w/],
  [PY, 3, 'SQL montado com variável', /\.execute(?:many)?\s*\(\s*(?:f['"]|['"][^'"]*['"]\s*(?:%|\+|\.format))/],
  [PY, 2, 'comando passando pelo shell', /shell\s*=\s*True|(?<!\w)os\.(?:system|popen)\s*\((?!\s*['"][^'"]*['"]\s*\))/],
  [PY, 2, 'leitura insegura de dados (pickle/yaml)', /(?<!\w)(?:pickle|marshal)\.loads?\s*\(|yaml\.load\s*\((?!.*Safe)/],
  [PHP, 3, 'entrada do usuário em comando, inclusão ou eval', /(?:eval|system|exec|passthru|shell_exec|popen|include|require)(?:_once)?\s*\(?[^;]*\$_(?:GET|POST|REQUEST|COOKIE)/],
  [PHP, 3, 'entrada do usuário em SQL', /(?:query|execute)\s*\([^;]*\$_(?:GET|POST|REQUEST|COOKIE)/],
  [PHP, 2, 'entrada do usuário exibida sem tratamento (XSS)', /echo\s+[^;]*\$_(?:GET|POST|REQUEST)/],
  [JAVA, 3, 'SQL montado com variável', /(?:executeQuery|executeUpdate|rawQuery|execSQL)\s*\(\s*"[^"]*"\s*\+/],
  [JAVA, 2, 'comando do sistema ou desserialização', /getRuntime\(\)\.exec\s*\(|new ObjectInputStream\s*\(/],
  [ANY, 3, 'chave privada dentro do código', /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/, /[A-Za-z0-9+/=]{40,}/],
  [ANY, 2, 'senha ou token escrito no código', /(?<![\w-])(?:password|passwd|senha|secret|api_?key|access_?token)['"]?\s*[:=]\s*['"][^'"\s${}<>%]{8,}['"]/i],
  [ANY, 2, 'verificação de certificado desligada', /rejectUnauthorized\s*:\s*false|verify\s*=\s*False|CURLOPT_SSL_VERIFYPEER\s*,\s*(?:0|false)/],
];
const SOURCE = /\.(c|h|cc|cpp|cxx|hpp|js|mjs|cjs|jsx|ts|tsx|vue|py|php|phtml|java|kt|rb|go|rs|sh|json|ya?ml|toml|ini|conf|properties)$/i;
const COMMENT = /^\s*(?:\/\/|\/?\*|#(?!\s*define)|<!--)/;
const LOW_PRIORITY = /(^|\/)(tests?|regress|fuzz[\w-]*|__tests__|examples?|docs?|contrib|vendor|third_party|samples?)\//i;
const MAX_LINE = 1000;

export function auditText(name, text) {
  const rules = RULES.filter(([files]) => files.test(name));
  const lines = text.split('\n');
  const findings = [];
  for (const [index, line] of lines.entries()) {
    if (line.length > MAX_LINE || COMMENT.test(line)) continue;
    for (const [, weight, title, pattern, nextLine] of rules) {
      if (pattern.test(line) && !(nextLine && !nextLine.test(lines[index + 1] ?? ''))) findings.push({ name, line: index + 1, weight, title, ...assess(lines, index, title), code: lines.slice(Math.max(0, index - 3), index + 3).map((l, i) => `${Math.max(0, index - 3) + i + 1}: ${redact(l.trimEnd().slice(0, 160))}`) });
    }
  }
  return findings;
}

async function* sourceFiles({ file, inner }) {
  if (inner === null) {
    const files = fs.statSync(file).isDirectory() ? walk(file, 30, { left: 1_000_000 }) : [{ full: file, isDir: false }];
    for (const { full, isDir } of files) {
      if (isDir || !SOURCE.test(full)) continue;
      try { if (fs.statSync(full).size < 5_000_000) yield { name: full, data: fs.readFileSync(full) }; } catch { /* sem permissão de leitura */ }
    }
    return;
  }
  const zip = new ZipReader(file);
  try {
    const base = findEntry(zip, inner);
    for (const entry of zip.entries.values()) {
      if (base && entry.name !== base && !entry.name.startsWith(`${base}/`)) continue;
      if (!SOURCE.test(entry.name) || entry.size >= 5_000_000 || entry.encrypted) continue;
      yield { name: entry.name, data: zip.read(entry.name) };
    }
  } finally {
    zip.close();
  }
}

export async function auditCode(target, signal) {
  const findings = [];
  let files = 0;
  let clock = Date.now();
  for await (const { name, data } of sourceFiles(target)) {
    files += 1;
    if (!data.includes(0)) findings.push(...auditText(name.replace(/\\/g, '/'), data.toString('utf8')));
    if (Date.now() - clock > 100) {
      // Devolve o controle para o Ctrl+C funcionar durante a análise.
      await nextTick();
      signal?.throwIfAborted();
      clock = Date.now();
    }
  }
  const rank = (f) => f.weight + f.shift - (LOW_PRIORITY.test(f.name) ? 1.5 : 0);
  findings.sort((a, b) => rank(b) - rank(a) || a.name.localeCompare(b.name) || a.line - b.line);
  return { files, findings };
}

/** Lê um arquivo do código pelo caminho interno, esteja ele em pasta ou em zip. */
function sourceReader({ file, inner }) {
  const decode = (data) => data.toString('utf8');
  if (inner === null) {
    return { read: (name) => { try { return decode(fs.readFileSync(path.join(file, name))); } catch { return null; } }, close() {} };
  }
  const zip = new ZipReader(file);
  let base;
  try {
    base = findEntry(zip, inner);
    // Zips do GitHub têm uma única pasta no topo.
    const top = zip.entries.keys().next().value?.split('/')[0];
    if (!base && top && [...zip.entries.keys()].every((n) => n.startsWith(`${top}/`))) base = top;
  } catch (error) { zip.close(); throw error; }
  return { read: (name) => { try { return decode(zip.read(base ? `${base}/${name}` : name)); } catch { return null; } }, close: () => zip.close() };
}

async function officialCheck(target, { signal, sources }) {
  if (target.inner === null && !fs.statSync(target.file).isDirectory()) return null;
  const reader = sourceReader(target);
  try {
    return await checkFreebsd(reader.read, { signal, sources });
  } catch (error) {
    signal?.throwIfAborted();
    return { error: error.message };
  } finally {
    reader.close();
  }
}

/** Varia os tipos: evita mostrar dez vezes o mesmo problema. */
export function pickFindings(findings, count, perRule = 2) {
  const used = new Map();
  const seenFiles = new Set();
  return findings.filter((f) => {
    if (f.shift < 0) return false;
    const total = used.get(f.title) ?? 0;
    if (total >= perRule || seenFiles.has(f.name)) return false;
    used.set(f.title, total + 1);
    seenFiles.add(f.name);
    return true;
  }).slice(0, count);
}

const LEVEL = { 3: 'alta', 2: 'média', 1: 'baixa' };

export function countByRule(findings) {
  const totals = new Map();
  for (const f of findings) totals.set(f.title, { weight: f.weight, count: (totals.get(f.title)?.count ?? 0) + 1 });
  return [...totals].sort((a, b) => b[1].weight - a[1].weight || b[1].count - a[1].count).map(([title, { weight, count }]) => `${count}x [prioridade ${LEVEL[weight]}] ${title}`);
}

function saveReport(dir, label, { files, findings, official }) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `auditoria-${new Date().toISOString().replace(/[:.]/g, '-')}.md`);
  const body = findings.slice(0, 5000).map((f) => `## ${f.name}:${f.line}\n\n${f.title} (prioridade ${LEVEL[f.weight]}) — ${f.label}: ${f.why}\n\n\`\`\`\n${f.code.join('\n')}\n\`\`\`\n`);
  fs.writeFileSync(file, `# Auditoria de ${label}\n\n${files} arquivos analisados, ${findings.length} trechos suspeitos.\n\n${official?.results ? `## Avisos oficiais\n\n${describeOfficial(official).join('\n')}\n\n` : ''}**São suspeitas encontradas por padrões de texto, não vulnerabilidades confirmadas.** Cada uma precisa de revisão.\n\n${countByRule(findings).map((l) => `- ${l}`).join('\n')}\n\n${findings.length > 5000 ? 'Abaixo, os 5000 primeiros.\n\n' : ''}${body.join('\n')}`, { mode: 0o600 });
  return file;
}

export const auditTools = [{
  name: 'audit_code',
  description: 'Procura vulnerabilidades, brechas, falhas de segurança e erros perigosos em código-fonte de uma pasta, arquivo ou .zip. Use SEMPRE que pedirem isso, em vez de search_text.',
  schema: z.object({ path: z.string().default('.') }),
  prepare({ path: input }, ctx) {
    const target = locate(ctx.workspace, input);
    const label = ctx.workspace.relative(target.file) + (target.inner ? `/${target.inner}` : '');
    return {
      ...readPlan(ctx.workspace, target.file, target.file),
      target: target.file,
      summary: `procurar vulnerabilidades em ${label}`,
      run: async ({ signal } = {}) => {
        const result = await auditCode(target, signal);
        const official = await officialCheck(target, { signal, sources: ctx.sources });
        result.official = official;
        const officialText = official?.results ? ['VERIFICAÇÃO OFICIAL (a mais confiável; comece a resposta por ela):', ...describeOfficial(official), ''] : official?.error ? [`Não consegui consultar os avisos oficiais: ${official.error}`] : [];
        if (!result.files) return `Nenhum código-fonte reconhecido em ${label}. Nada foi analisado.`;
        const report = saveReport(ctx.reportsDir, label, result);
        const picked = pickFindings(result.findings, official?.results ? 5 : 7);
        ctx.audits.push({ label, report, ...result, picked });
        if (!result.findings.length) return `${result.files} arquivos analisados, nenhum padrão perigoso conhecido encontrado. Isso NÃO prova que o código é seguro.`;
        const dismissed = result.findings.filter((f) => f.shift < 0).length;
        return [
          ...officialText,
          `OUTRAS SUSPEITAS POR PADRÃO: ${result.files} arquivos analisados; ${result.findings.length} trechos SUSPEITOS (não confirmados):`,
          `${result.findings.filter((f) => f.shift > 0).length} com dado vindo de fora, ${dismissed} prováveis falsos alarmes já descartados.`,
          '\nExemplos. Você só viu estas linhas e NÃO sabe de onde vêm os dados, então nada aqui está confirmado. Classifique cada um como "merece verificação" ou "provável falso alarme" (constante, exemplo, já tratado, ou função própria do programa) e diga o que falta conferir. Pelo critério de segurança, só é falha se um atacante conseguir ganhar privilégio, injetar código, vazar dados ou derrubar o sistema; função perigosa sozinha não basta. Não escreva "risco real" nem "vulnerabilidade confirmada":',
          ...picked.map((f) => `\n${f.name}:${f.line} — ${f.title}. Evidência: ${f.label}, ${f.why}. Se confirmada: ${criterionFor(f.title)}\n${f.code.join('\n')}`),
        ].join('\n').slice(0, 6500);
      },
    };
  },
}];
