import { styleText } from 'node:util';
import { describeOfficial } from '../tools/advisories.js';
import { countByRule } from '../tools/audit.js';

/** Remove sequências de controle: impede que um texto externo disfarce o que aparece na tela. */
export function sanitize(text) {
  /* eslint-disable-next-line no-control-regex */
  return String(text).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '');
}

const paint = (style, text) => styleText(style, String(text), { stream: process.stdout });
export const dim = (t) => paint('dim', t);
export const bold = (t) => paint('bold', t);
export const red = (t) => paint('red', t);
export const green = (t) => paint('green', t);
export const yellow = (t) => paint('yellow', t);
export const pink = (t) => paint('magentaBright', t);

export function colorDiff(patch) {
  return sanitize(patch).split('\n').slice(2).map((line) => {
    if (line.startsWith('+') && !line.startsWith('+++')) return green(line);
    if (line.startsWith('-') && !line.startsWith('---')) return red(line);
    return dim(line);
  }).join('\n');
}

export function formatSources(sources) {
  const lines = [];
  if (sources.opened.size) lines.push(bold('Fontes lidas:'), ...[...sources.opened].map(([url, title], i) => `  ${i + 1}. ${sanitize(title)}\n     ${dim(sanitize(url))}`));
  const others = [...sources.found].filter(([url]) => !sources.opened.has(url)).slice(0, 5);
  if (others.length) lines.push(dim('Encontradas na pesquisa, mas não abertas:'), ...others.map(([url]) => dim(`  - ${sanitize(url)}`)));
  return lines.join('\n');
}

export function originNote({ toolsUsed, sources }) {
  if (sources.opened.size || sources.found.size) return 'Origem: internet + modelo local';
  return toolsUsed ? 'Origem: ferramentas locais + modelo local' : 'Origem: conhecimento do modelo (pode estar desatualizado)';
}

/** Resultado da auditoria contado pelo código, para conferir com o que o modelo disse. */
export function formatAudits(audits) {
  return audits.map((a) => [
    bold(`Auditoria de ${sanitize(a.label)}: ${a.files} arquivos, ${a.findings.length} trechos suspeitos (não confirmados)`),
    ...(a.official?.results ? describeOfficial(a.official).map((line) => sanitize(`  ${line}`)) : []),
    ...(a.official?.error ? [yellow(`  Avisos oficiais não consultados: ${sanitize(a.official.error)}`)] : []),
    ...countByRule(a.findings).map((line) => `  ${line}`),
    ...a.picked.map((f) => dim(`  - ${sanitize(f.name)}:${f.line} ${f.title} (${f.label}: ${f.why})`)),
    yellow('  São suspeitas achadas por padrões, não falhas confirmadas. A explicação do modelo também pode errar.'),
    `Relatório completo: ${a.report}`,
  ].join('\n')).join('\n');
}

/** Pesquisou e não leu nada: a resposta não tem base, diga o modelo o que disser. */
export function unverifiedNote(searched, sources) {
  return searched && !sources.opened.size ? 'NÃO CONFIRMADO: ela pesquisou, mas não leu nenhuma página. A resposta acima pode ser inventada.' : '';
}

/** Avisa quando a resposta afirma uma alteração que não aconteceu. */
export function falseClaimNote(answer, editedFiles) {
  const claims = /\b(alterei|corrigi|criei|editei|modifiquei|atualizei|modificamos|corrigimos|alteramos|(correção|alteração) aplicada|arquivo (foi )?(criado|alterado|atualizado|corrigido))\b/i.test(answer);
  return claims && !editedFiles ? 'Atenção: a resposta fala em alteração, mas nenhum arquivo foi gravado nesta rodada.' : '';
}
