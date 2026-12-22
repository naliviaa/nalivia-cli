/**
 * Métodos de especialista. O código reconhece o assunto e entrega ao modelo
 * um roteiro curto: modelos pequenos seguem passos melhor do que um "aja como".
 */
const SPECIALISTS = [
  {
    name: 'segurança',
    match: /vul?nerab|brecha|falhas? de seguran|seguran[cç]a d[oe]|exploit|\bcve\b|invas|inje[cç][aã]o|audit(e|ar|oria)|pentest|procur\w* (os )?(erros?|bugs?|falhas?)|encontr\w* (os )?(erros?|bugs?|falhas?)/i,
    steps: 'Aja como analista de segurança. 1) Localize o código (find_files se faltar o caminho). 2) Chame audit_code nele. 3) Abra com read_file o trecho dos 2 achados mais graves para ver de onde vem o dado. 4) Comece pela verificação oficial, se houver: ela compara o código com os patches publicados. Depois relate as suspeitas: arquivo:linha, o problema, se merece verificação ou é provável falso alarme, o que falta conferir e a correção. São suspeitas: nunca diga que está confirmado.',
  },
  {
    name: 'testes',
    match: /\btestes?\b|playwright|cypress|\bjest\b|pytest|automa[cç][aã]o de teste|\bqa\b/i,
    steps: 'Aja como analista de testes. 1) Leia a configuração e os testes envolvidos. 2) Leia o código testado. 3) Se for preciso executar, use run_command. 4) Relate o que falhou, a causa com arquivo:linha e a correção. Não enfraqueça testes.',
  },
  {
    name: 'programação',
    match: /\b(bug|c[oó]digo|fun[cç][aã]o|script|refator\w*|programa\w*|api|debug\w*|depur\w*|compil\w*|implement\w*)\b/i,
    steps: 'Aja como programador experiente. 1) Encontre os arquivos envolvidos (list_files, search_text). 2) Leia antes de concluir. 3) Faça a menor mudança que resolve. 4) Confira o resultado e explique com arquivo:linha.',
  },
  {
    name: 'documentos',
    match: /\.(pdf|docx?|xlsx?|pptx?|odt|csv)\b|planilha|contrato|relat[oó]rio|documento/i,
    steps: 'Aja como analista de documentos. 1) Localize o arquivo. 2) Leia até o fim, continuando com start quando houver mais. 3) Responda citando página, aba ou linha. Diga o que não encontrou.',
  },
  {
    name: 'pesquisa',
    match: /pesquis|internet|not[ií]cia|atual(mente|izad)|[uú]ltim[ao]s?|vers[aã]o mais|quem (é|foi|ganhou)|qual (é |foi )?[oa] .*(mais|melhor)|\b20[2-9]\d\b/i,
    steps: 'Aja como pesquisador. 1) Use web_search com poucas palavras-chave, corrigindo nomes digitados errado. 2) Se vier fraco, tente em inglês ou outros termos. 3) Abra a melhor página com open_page. 4) Responda só o que a página diz. Se não achar, diga claramente "não encontrei"; não deduza de trechos soltos.',
  },
];

export const detectSpecialist = (input) => SPECIALISTS.find((s) => s.match.test(input)) ?? null;

/**
 * Decide se o modelo parou cedo demais. Devolve o empurrão a dar, ou null.
 * Uma recusa da usuária nunca gera insistência.
 */
export function nextPush({ results, sources, wrote, askedPage }) {
  if (results.some((r) => r.denied)) return null;
  const last = results.at(-1);
  if (last && !last.ok) {
    return `A última ferramenta falhou, então a tarefa NÃO foi feita: ${last.content.slice(0, 300)}\nResolva sozinha: use outro caminho, find_files, outra ferramenta ou outros termos. Não peça ajuda ainda.`;
  }
  const searched = results.some((r) => r.name === 'web_search');
  if (!askedPage && searched && sources.found.size && !sources.opened.size && !wrote) {
    return 'Você pesquisou, mas não abriu nenhuma página. Abra com open_page o resultado que trata exatamente do assunto e responda com base nele. Se nenhum resultado tratar do assunto, responda "não encontrei" sem deduzir.';
  }
  return null;
}
