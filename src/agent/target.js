import { locate } from '../tools/files.js';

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

/** O que auditar: caminho escrito > último arquivo da conversa > projeto aberto (só se ela falar dele). */
export function auditTarget(input, ctx) {
  if (!ACTION.test(input)) return null;
  return pathInText(ctx.workspace, input) ?? ctx.focus ?? (ABOUT_CODE.test(input) && !/downloads|\.\w{2,4}\b/i.test(input) ? '.' : null);
}
