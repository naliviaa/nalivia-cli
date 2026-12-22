import fs from 'node:fs';
import path from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { withZip } from './zip.js';

const MAX_UNZIPPED = 300_000_000;

/** Descobre o tipo pelo conteúdo, não pela extensão. */
export function detectFormat(file) {
  if (!fs.statSync(file).isFile()) throw new Error('Não é um arquivo.');
  const handle = fs.openSync(file, 'r');
  const head = Buffer.alloc(8192);
  let size;
  try { size = fs.readSync(handle, head, 0, head.length, 0); } finally { fs.closeSync(handle); }
  const bytes = head.subarray(0, size);
  const ascii = bytes.toString('latin1');
  if (ascii.slice(0, 1024).includes('%PDF-')) return 'pdf';
  if (ascii.startsWith('PK\u0003\u0004') || ascii.startsWith('PK\u0005\u0006')) return 'zip';
  if (ascii.startsWith('\u0089PNG') || ascii.startsWith('\u00ff\u00d8\u00ff') || (ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WEBP')) return 'image';
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be';
  return bytes.includes(0) ? 'binary' : 'text';
}

async function pdfToText(file, signal) {
  const { extractText, getDocumentProxy } = await import('unpdf');
  const pdf = await getDocumentProxy(new Uint8Array(fs.readFileSync(file)), { isEvalSupported: false, verbosity: 0 });
  try {
    signal?.throwIfAborted();
    const { text } = await extractText(pdf, { mergePages: false });
    if (!text.some((page) => page.trim())) return `PDF com ${text.length} página(s), mas sem texto: provavelmente são imagens digitalizadas.`;
    return text.map((page, i) => `[página ${i + 1} de ${text.length}]\n${page}`).join('\n');
  } finally {
    await pdf.destroy?.();
  }
}

const ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const unescapeXml = (text) => text.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) => {
  const code = hex ? parseInt(hex, 16) : Number(dec);
  if (name) return ENTITIES[name] ?? all;
  return code <= 0x10ffff ? String.fromCodePoint(code) : all;
});
const stripTags = (xml) => unescapeXml(xml.replace(/<[^>]*>/g, ''));
/** Fim de parágrafo vira quebra de linha; o restante das marcas some. */
const paragraphs = (xml, end) => stripTags(xml.replace(/[\r\n]+/g, ' ').replace(/<[\w]+:tab(?=[\s/>])[^>]*>/g, '\t').replace(end, '\n')).replace(/\n{3,}/g, '\n\n').trim();
const byNumber = (a, b) => Number(/(\d+)\.xml$/.exec(a)?.[1]) - Number(/(\d+)\.xml$/.exec(b)?.[1]);

function sheetToText(xml, shared) {
  return [...xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)].map(([, row]) => [...row.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)].flatMap(([, attrs, body = '']) => {
    const ref = /\br="([A-Z]+\d+)"/.exec(attrs)?.[1] ?? '?';
    const raw = /<v[^>]*>([\s\S]*?)<\/v>/.exec(body)?.[1];
    const value = /\bt="s"/.test(attrs) ? shared[Number(raw)] : /\bt="inlineStr"/.test(attrs) ? stripTags(body) : unescapeXml(raw ?? '');
    const formula = /<f[^>]*>([\s\S]+?)<\/f>/.exec(body)?.[1];
    return value || formula ? [`${ref}: ${value ?? ''}${formula ? ` (=${unescapeXml(formula)})` : ''}`] : [];
  }).join(' | ')).filter(Boolean).join('\n');
}

function zipToText(file) {
  const listing = withZip(file, ({ entries }) => [...entries.values()].map((e) => ({ name: e.name, size: e.size })));
  const wanted = /^(word\/(document|footnotes)\.xml|xl\/(workbook|sharedStrings)\.xml|xl\/worksheets\/sheet\d+\.xml|ppt\/slides\/slide\d+\.xml|content\.xml)$/;
  if (!listing.some((e) => wanted.test(e.name))) {
    return `Arquivo compactado com ${listing.length} itens. Para abrir um item, use read_file com ${path.basename(file)}/<item>.\n${listing.map((e) => `${e.name} (${e.size} bytes)`).join('\n')}`;
  }
  let total = 0;
  const files = unzipSync(new Uint8Array(fs.readFileSync(file)), {
    filter: ({ name, originalSize }) => {
      if (!wanted.test(name)) return false;
      total += originalSize;
      if (total > MAX_UNZIPPED) throw new Error('Documento grande demais depois de descompactado.');
      return true;
    },
  });
  const names = Object.keys(files);
  const xml = (name) => (files[name] ? strFromU8(files[name]) : '');
  if (files['word/document.xml']) return [paragraphs(xml('word/document.xml'), /<\/w:p>|<w:br[^>]*>/g), paragraphs(xml('word/footnotes.xml'), /<\/w:p>/g)].filter(Boolean).join('\n[notas]\n');
  if (files['xl/workbook.xml']) {
    const shared = [...xml('xl/sharedStrings.xml').matchAll(/<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g)].map(([, body = '']) => stripTags(body));
    const titles = [...xml('xl/workbook.xml').matchAll(/<sheet\b[^>]*\bname="([^"]*)"/g)].map(([, name]) => unescapeXml(name));
    const sheets = names.filter((n) => n.startsWith('xl/worksheets/')).sort(byNumber);
    return `Planilhas: ${titles.join(', ')}\n${sheets.map((n, i) => `[aba ${i + 1}]\n${sheetToText(xml(n), shared)}`).join('\n')}`;
  }
  const slides = names.filter((n) => n.startsWith('ppt/slides/')).sort(byNumber);
  if (slides.length) return slides.map((n, i) => `[slide ${i + 1}]\n${paragraphs(xml(n), /<\/a:p>/g)}`).join('\n');
  if (files['content.xml']) return paragraphs(xml('content.xml'), /<\/(text:p|text:h|table:table-row)>/g);
  return '';
}

/** Formato desconhecido: primeiros bytes e os textos legíveis que houver dentro. */
async function* rawLines(file, signal) {
  const { size } = fs.statSync(file);
  let number = 1;
  let first = true;
  let pending = '';
  yield { number, text: `Arquivo binário de formato não reconhecido, ${size} bytes. Abaixo, os bytes iniciais e os textos encontrados.` };
  for await (const chunk of fs.createReadStream(file, { signal, highWaterMark: 256 * 1024 })) {
    if (first) {
      for (let i = 0; i < Math.min(chunk.length, 128); i += 16) yield { number: ++number, text: `${i.toString(16).padStart(6, '0')}  ${chunk.subarray(i, i + 16).toString('hex').replace(/../g, '$& ')}` };
      first = false;
    }
    const parts = (pending + chunk.toString('latin1')).split(/[^\x20-\x7e\xa0-\xff]+/);
    pending = parts.pop();
    if (pending.length > 100_000) { parts.push(pending); pending = ''; }
    for (const text of parts) if (/[\w ]{6,}/.test(text)) yield { number: ++number, text };
  }
  if (/[\w ]{6,}/.test(pending)) yield { number: ++number, text: pending };
}

function* textLines(text) {
  let number = 0;
  for (const line of text.split(/\r?\n/)) yield { number: ++number, text: line };
}

/** Converte um arquivo não textual em linhas. Guarda o último resultado para a leitura continuar rápida. */
export async function* convertedLines(file, format, { signal, cache, describeImage, question = '' }) {
  if (format === 'binary') { yield* rawLines(file, signal); return; }
  const { mtimeMs, size } = fs.statSync(file);
  const key = [file, mtimeMs, size, format === 'image' ? question : ''].join('|');
  if (cache.key !== key) {
    let text;
    if (format === 'pdf') text = await pdfToText(file, signal);
    else if (format === 'zip') text = zipToText(file);
    else if (format === 'image') text = await describeImage(fs.readFileSync(file).toString('base64'), question, signal);
    else text = new TextDecoder(format).decode(fs.readFileSync(file));
    Object.assign(cache, { key, text });
  }
  yield* textLines(cache.text);
}
