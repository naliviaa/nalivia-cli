import { Readability } from '@mozilla/readability';
import { parseHTML } from 'linkedom';
import { httpGet } from './http.js';

const tidy = (text) => text.replace(/[ \t\u00a0]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

export function htmlToText(html) {
  const { document } = parseHTML(html);
  const title = document.querySelector('title')?.textContent?.trim() ?? '';
  for (const node of document.querySelectorAll('script, style, noscript, template, svg, [hidden], [aria-hidden="true"]')) node.remove();
  const withBreaks = (root) => {
    // Cada linha de tabela em uma linha de texto; tabelas usadas só como layout ficam como estão.
    for (const row of root.querySelectorAll('tr')) {
      const cells = [...row.querySelectorAll('td, th')].map((c) => c.textContent.replace(/\s+/g, ' ').trim());
      if (cells.length > 1 && !row.querySelector('table') && cells.every((c) => c.length < 300)) row.textContent = `${cells.join(' | ')}\n`;
    }
    for (const node of root.querySelectorAll('p, br, li, h1, h2, h3, h4, pre, tr, div')) node.append('\n');
    return tidy(root.textContent ?? '');
  };
  const article = new Readability(document.cloneNode(true)).parse();
  if (article?.content && article.textContent.trim().length > 200) {
    return { title: article.title || title, text: withBreaks(parseHTML(`<html><body>${article.content}</body></html>`).document.body) };
  }
  return { title, text: document.body ? withBreaks(document.body) : '' };
}

const htmlBody = (html) => htmlToText(`<html><body>${html}</body></html>`).text;

/** O Stack Overflow recusa leitura automática das páginas, mas oferece uma API oficial gratuita. */
async function readStackOverflow(id, options) {
  const api = async (path) => JSON.parse((await httpGet(`https://api.stackexchange.com/2.3/questions/${id}${path}`, options)).text).items;
  const [[question], answers] = await Promise.all([
    api('?site=stackoverflow&filter=withbody'),
    api('/answers?site=stackoverflow&filter=withbody&sort=votes&order=desc&pagesize=3'),
  ]);
  if (!question) throw new Error('Pergunta não encontrada no Stack Overflow.');
  const parts = answers.map((a) => `RESPOSTA (${a.score} votos${a.is_accepted ? ', aceita' : ''}):\n${htmlBody(a.body)}`);
  return { url: question.link, title: htmlBody(question.title), text: [`PERGUNTA:\n${htmlBody(question.body)}`, ...parts].join('\n\n') };
}

export async function readPage(url, options) {
  const { hostname, pathname } = new URL(url);
  const question = hostname === 'stackoverflow.com' && /^\/(?:questions|q)\/(\d+)/.exec(pathname);
  if (question) return readStackOverflow(question[1], options);
  const page = await httpGet(url, options);
  if (/html/i.test(page.type)) return { url: page.url, ...htmlToText(page.text) };
  if (/^(text\/|application\/(json|xml|javascript))/i.test(page.type)) return { url: page.url, title: page.url, text: page.text };
  throw new Error(`Tipo de conteúdo não suportado: ${page.type || 'desconhecido'}`);
}

/** Escolhe os parágrafos que mais têm a ver com a pergunta, mantendo a ordem original. */
export function pickRelevant(text, query, maxChars) {
  if (text.length <= maxChars) return text;
  const words = [...new Set((query ?? '').toLowerCase().match(/[\p{L}\p{N}_.]{3,}/gu) ?? [])];
  const blocks = text.split(/\n+/).filter(Boolean).flatMap((b) => b.match(/[\s\S]{1,1200}/g));
  const ranked = blocks.map((block, index) => {
    const lower = block.toLowerCase();
    return { block, index, score: words.filter((w) => lower.includes(w)).length };
  }).sort((a, b) => b.score - a.score || a.index - b.index);
  const chosen = [];
  let size = 0;
  for (const item of ranked) {
    if (size + item.block.length > maxChars) continue;
    chosen.push(item);
    size += item.block.length + 1;
  }
  return chosen.sort((a, b) => a.index - b.index).map((c) => c.block).join('\n');
}
