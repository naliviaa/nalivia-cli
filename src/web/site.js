import { parseHTML } from 'linkedom';
import { httpGet } from './http.js';
import { htmlToText } from './page.js';

/** Sites oficiais que ela pode abrir só pelo nome do projeto. */
const SITES = {
  freebsd: 'https://www.freebsd.org/', openbsd: 'https://www.openbsd.org/', debian: 'https://www.debian.org/', ubuntu: 'https://ubuntu.com/',
  openssl: 'https://www.openssl.org/', openssh: 'https://www.openssh.com/', nginx: 'https://nginx.org/', postgresql: 'https://www.postgresql.org/',
  python: 'https://www.python.org/', django: 'https://www.djangoproject.com/', nodejs: 'https://nodejs.org/en', playwright: 'https://playwright.dev/',
};

/** Páginas certas para assuntos comuns, quando a navegação do site não deixa claro. */
const KNOWN_PAGES = [
  { host: 'www.freebsd.org', topic: /support|security|eol|release/, urls: ['https://www.freebsd.org/security/', 'https://www.freebsd.org/security/advisories/'] },
];

const TRANSLATE = {
  suporte: 'support supported eol', vulnerabilidade: 'security advisory vulnerability cve', vunerabilidade: 'security advisory vulnerability cve', seguranca: 'security advisory',
  brecha: 'security advisory vulnerability', falha: 'security advisory vulnerability', versao: 'version release', versoes: 'version release', lancamento: 'release',
  documentacao: 'docs documentation', noticia: 'news', baixar: 'download', instalacao: 'install installation', erro: 'error', correcao: 'fix corrected patch', validade: 'eol end-of-life', fim: 'eol',
};

/** Palavras da pergunta mais as equivalentes em inglês: quase toda documentação técnica está em inglês. */
export function expandQuery(text) {
  const words = text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().match(/[a-z0-9.-]{3,}/g) ?? [];
  return [...new Set(words.flatMap((w) => [w, ...(TRANSLATE[w] ?? TRANSLATE[w.replace(/s$/, '')] ?? '').split(' ')]).filter(Boolean))].join(' ');
}

export function knownSite(text) {
  const words = text.toLowerCase().replace(/node\.?js/g, 'nodejs').match(/[a-z]+/g) ?? [];
  return SITES[words.find((w) => SITES[w])] ?? null;
}

export const isOfficial = (url) => Object.values(SITES).some((site) => new URL(site).host === new URL(url).host);

/** Links da página ordenados pela semelhança com a aba pedida. */
export function rankLinks(html, base, section) {
  const { document } = parseHTML(html);
  const words = expandQuery(section).split(' ').filter((w) => !/^(site|aba|pagina|leia|ler|para|dos?|das?|uma?|que)$/.test(w));
  const best = new Map();
  for (const a of document.querySelectorAll('a[href]')) {
    const url = URL.parse(a.getAttribute('href'), base);
    if (!url || url.host !== new URL(base).host || !/^https?:$/.test(url.protocol)) continue;
    url.hash = '';
    const text = (a.textContent ?? '').trim().toLowerCase();
    const score = words.reduce((sum, w) => sum + (text.includes(w) ? 2 : 0) + (url.pathname.toLowerCase().includes(w) ? 1 : 0), 0) - url.pathname.split('/').length / 10;
    if (score > 0.5 && url.href !== base && score > (best.get(url.href)?.score ?? 0)) best.set(url.href, { url: url.href, text: text.slice(0, 80), score });
  }
  return [...best.values()].sort((a, b) => b.score - a.score);
}

/** Abre o site, acha a aba pedida e devolve o texto das páginas encontradas. */
export async function readSection(start, section, options, get = httpGet) {
  const home = await get(start, options);
  const query = expandQuery(section);
  const known = KNOWN_PAGES.find((k) => k.host === new URL(home.url).host && k.topic.test(query));
  const urls = known ? known.urls : rankLinks(home.text, home.url, section).slice(0, 2).map((l) => l.url);
  const settled = await Promise.allSettled(urls.map((url) => get(url, options)));
  options?.signal?.throwIfAborted();
  const pages = settled.filter((s) => s.status === 'fulfilled').map(({ value }) => ({ url: value.url, ...htmlToText(value.text) }));
  return pages.length ? pages : [{ url: home.url, ...htmlToText(home.text) }];
}
