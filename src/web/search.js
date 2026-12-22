import { parseHTML } from 'linkedom';
import { httpGet } from './http.js';

const plain = (html) => (parseHTML(`<html><body>${html ?? ''}</body></html>`).document.body.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
const q = encodeURIComponent;

/** Documentações oficiais: uma página que lista todas as outras. */
const DOCS = [
  { words: /playwright/i, index: 'https://playwright.dev/sitemap.xml', skip: /\/(python|java|dotnet|community|next)\// },
  { words: /\bnode(\.?js)?\b/i, index: 'https://nodejs.org/api/index.html' },
  { words: /\bpython\b/i, index: 'https://docs.python.org/3/library/index.html' },
  { words: /\bjest\b/i, index: 'https://jestjs.io/sitemap.xml' },
  { words: /\bcypress\b/i, index: 'https://docs.cypress.io/sitemap.xml' },
  { words: /\bdocker\b/i, index: 'https://docs.docker.com/sitemap.xml' },
  { words: /\bvite\b/i, index: 'https://vite.dev/sitemap.xml' },
];

/** Acha, no índice da documentação, as páginas cujo endereço combina com a pesquisa. */
export function matchDocs(indexText, base, query, skip) {
  const words = query.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu)?.map((w) => w.replace(/s$/, '')) ?? [];
  const urls = new Set();
  for (const [, href] of indexText.matchAll(/(?:<loc>|href=")([^<"#]+)/g)) {
    const url = URL.parse(href, base);
    if (url && url.host === new URL(base).host && !skip?.test(url.pathname) && !/\.(css|js|png|svg|ico|json|xml)$/.test(url.pathname)) urls.add(url.href);
  }
  return [...urls].map((url) => {
    const { pathname } = new URL(url);
    return { url, title: pathname, score: words.filter((w) => pathname.toLowerCase().includes(w)).length };
  }).filter((r) => r.score).sort((a, b) => b.score - a.score || a.url.length - b.url.length).slice(0, 3)
    .map(({ url, title }) => ({ url, title, snippet: 'Documentação oficial' }));
}

/** Fontes oficiais, gratuitas e sem chave. */
export const providers = {
  async docs(query, signal, _get, getText = async (url, options) => (await httpGet(url, options)).text) {
    const matches = DOCS.filter((d) => d.words.test(query));
    const lists = await Promise.all(matches.map(async (d) => matchDocs(await getText(d.index, { signal }), d.index, query, d.skip)));
    return lists.flat();
  },
  async stackoverflow(query, signal, get) {
    const { items } = await get(`https://api.stackexchange.com/2.3/search/advanced?order=desc&sort=relevance&site=stackoverflow&pagesize=4&filter=withbody&q=${q(query)}`, { signal });
    return items.map((i) => ({ title: plain(i.title), url: i.link, snippet: plain(i.body) }));
  },
  async github(query, signal, get) {
    const { items } = await get(`https://api.github.com/search/repositories?per_page=4&q=${q(query)}`, { signal });
    return items.map((i) => ({ title: i.full_name, url: i.html_url, snippet: `${i.description ?? ''} (${i.stargazers_count} estrelas)`.trim() }));
  },
  async mdn(query, signal, get) {
    const { documents } = await get(`https://developer.mozilla.org/api/v1/search?size=4&q=${q(query)}`, { signal });
    return documents.map((d) => ({ title: d.title, url: `https://developer.mozilla.org${d.mdn_url}`, snippet: plain(d.summary) }));
  },
  async npm(query, signal, get) {
    const { objects } = await get(`https://registry.npmjs.org/-/v1/search?size=4&text=${q(query)}`, { signal });
    return objects.map(({ package: p }) => ({ title: `${p.name} ${p.version}`, url: `https://www.npmjs.com/package/${p.name}`, snippet: p.description ?? '' }));
  },
  async wikipedia(query, signal, get) {
    const results = await Promise.all(['pt', 'en'].map(async (lang) => {
      const data = await get(`https://${lang}.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=3&srsearch=${q(query)}`, { signal });
      return data.query.search.map((r) => ({ title: r.title, url: `https://${lang}.wikipedia.org/wiki/${q(r.title.replace(/ /g, '_'))}`, snippet: plain(r.snippet) }));
    }));
    return results.flat();
  },
};

const getJson = async (url, options) => JSON.parse((await httpGet(url, options)).text);

async function searchSearxng(base, query, signal) {
  // Endereço escolhido por você na configuração, por isso pode ser local.
  const url = new URL('search', base.endsWith('/') ? base : `${base}/`);
  url.search = new URLSearchParams({ q: query, format: 'json' });
  const timeout = AbortSignal.timeout(20_000);
  const response = await fetch(url, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  if (!response.ok) throw new Error(`SearXNG respondeu HTTP ${response.status}`);
  return (await response.json()).results.slice(0, 8).map((r) => ({ title: r.title, url: r.url, snippet: plain(r.content) }));
}

export const DEFAULT_SOURCES = ['docs', 'stackoverflow', 'github', 'mdn', 'wikipedia'];

/** Busca em paralelo; a falha de uma fonte não derruba as outras. */
export async function webSearch(query, { source, searxngUrl, signal, get = getJson } = {}) {
  const jobs = {};
  if (source) jobs[source] = providers[source](query, signal, get);
  else if (searxngUrl) jobs.searxng = searchSearxng(searxngUrl, query, signal);
  else for (const name of DEFAULT_SOURCES) jobs[name] = providers[name](query, signal, get);

  const names = Object.keys(jobs);
  const settled = await Promise.allSettled(Object.values(jobs));
  signal?.throwIfAborted();
  const lists = [];
  const errors = [];
  settled.forEach((item, i) => {
    if (item.status === 'fulfilled') lists.push(item.value.map((r) => ({ ...r, source: names[i] })));
    else errors.push(`${names[i]}: ${item.reason.message}`);
  });
  // Intercala as fontes para nenhuma dominar a lista.
  const results = [];
  for (let i = 0; i < 8; i += 1) for (const list of lists) if (list[i] && results.length < 10) results.push(list[i]);
  return { results, errors };
}
