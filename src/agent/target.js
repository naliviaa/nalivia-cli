import { locate } from '../tools/files.js';
import { knownSite } from '../web/site.js';

/** Acha no texto um caminho que existe de verdade, tolerando espaço depois da barra e palavras em volta. */
export function pathInText(workspace, text) {
  for (const [start] of text.matchAll(/(?:~|[A-Za-z]:)?[\\/][^"'\n]*/g)) {
    const words = start.replace(/([\\/])\s+(?=\S)/g, '$1').split(' ');
    for (let count = words.length; count > 0; count -= 1) {
      const candidate = words.slice(0, count).join(' ').replace(/[?!,;.]+$/, '');
      if (candidate.length < 2) continue;
      try {
        locate(workspace, candidate);
        return candidate;
      } catch { /* tenta com menos palavras */ }
    }
  }
  return null;
}

const ACTION = /procur|encontr|ach(e|ar)|analis|audit|busc|verifi|ident|investig|examin|revis/i;
const ABOUT_CODE = /c[oó]digo|projeto|arquivo|pasta|\bzip\b|reposit|(nele|nela|nisso|nesse|neste|a[ií])\b/i;

/** Pedido para ler um site: devolve o endereço e a seção, ou null. */
export function siteRequest(input, ctx) {
  if (!/\b(site|aba|p[aá]gina oficial|portal)\b/i.test(input)) return null;
  const site = /https?:\/\/[^\s"')]+/.exec(input)?.[0] ?? knownSite(input) ?? knownSite((ctx.workspace.focus ?? '').split(/[\\/]/).at(-1)) ?? ctx.lastPage?.url;
  return site ? { site, section: input.replace(/https?:\/\/\S+|(?:~|[A-Za-z]:)?[\\/]\S+/g, '').split(/,|\be (?:veja|analise|procure|compare|identifique)\b/i)[0].trim().slice(0, 100) || 'suporte' } : null;
}

/** Mensagem curta colada de uma página já lida, como uma data: devolve as linhas em que aparece. */
export function quoteFromPage(input, page) {
  const text = input.trim();
  if (!page || text.length < 6 || text.length > 120) return null;
  const lines = page.text.split('\n').filter((l) => l.toLowerCase().includes(text.toLowerCase()));
  return lines.length ? `${page.title} (${page.url}):\n${lines.slice(0, 5).join('\n').slice(0, 800)}` : null;
}

/** O que auditar: caminho escrito > último arquivo da conversa > projeto aberto (só se ela falar dele). */
export function auditTarget(input, ctx) {
  if (!ACTION.test(input)) return null;
  return pathInText(ctx.workspace, input) ?? ctx.workspace.focus ?? (ABOUT_CODE.test(input) && !/downloads|\.\w{2,4}\b/i.test(input) ? '.' : null);
}
