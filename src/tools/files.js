import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setImmediate as nextTick } from 'node:timers/promises';
import { createTwoFilesPatch } from 'diff';
import { z } from 'zod';
import { isSensitiveName } from '../permissions/paths.js';
import { readAnyLines, readLines, readText } from './text.js';
import { findEntry, withZip } from './zip.js';

const IGNORED = new Set(['node_modules', '.git', 'dist', 'build', 'coverage', '.venv', 'venv', '__pycache__', '.next', '.cache', 'test-results', 'playwright-report']);
const MAX_EXCERPT = 6000;
const MAX_LINE = 2000;

const MAX_WALK = 20_000;

/** Percorre a pasta sem seguir links e sem mostrar arquivos sensíveis. */
export function* walk(dir, depth, budget = { left: MAX_WALK }) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (IGNORED.has(entry.name) || entry.isSymbolicLink()) continue;
    if (isSensitiveName(entry.name)) continue;
    if (budget.left-- <= 0) return;
    const full = path.join(dir, entry.name);
    yield { full, isDir: entry.isDirectory() };
    if (entry.isDirectory() && depth > 1) yield* walk(full, depth - 1, budget);
  }
}

/**
 * Modelos pequenos erram muito o caminho. Se houver um único arquivo com o
 * mesmo nome no projeto, usa esse; se houver vários, sugere.
 */
function findExisting(workspace, input) {
  const file = workspace.resolve(input);
  if (fs.existsSync(file)) return file;
  if (!workspace.isInside(file)) throw new Error(`Arquivo não encontrado: ${file}. NÃO invente caminhos: chame find_files com name="${path.basename(file)}" e a pasta onde procurar.`);
  const name = path.basename(file).toLowerCase();
  const similar = [];
  for (const { full, isDir } of walk(workspace.root, 8)) {
    if (!isDir && path.basename(full).toLowerCase() === name) similar.push(full);
    if (similar.length === 5) break;
  }
  if (similar.length === 1) return similar[0];
  throw new Error(`Arquivo não encontrado: ${workspace.relative(file)}. ${similar.length ? `Você quis dizer: ${similar.map((f) => workspace.relative(f)).join(', ')}?` : 'Use list_files para ver os caminhos.'}`);
}

/**
 * Separa o arquivo real do caminho dentro de um .zip.
 * Aceita "x.zip/pasta/a.c" e também "x/pasta/a.c" quando só existe x.zip.
 */
export function locate(workspace, input) {
  try {
    return locateExact(workspace, input);
  } catch (error) {
    // "x.zip" ou "src/a.c" sozinhos: tenta dentro do arquivo em foco na conversa.
    const { focus } = workspace;
    const parts = input.replace(/^\.[\\/]/, '').split(/[\\/]/);
    if (!focus || path.isAbsolute(input) || input.startsWith('~')) throw error;
    const name = path.basename(focus);
    if (parts[0] === name || (parts[0] === name.replace(/\.zip$/i, '') && parts.length === 1)) {
      const rest = parts.slice(1).join('/');
      return locateExact(workspace, rest ? path.join(focus, rest) : focus);
    }
    if (/\.zip$/i.test(focus)) {
      try {
        const place = { file: focus, inner: withZip(focus, (zip) => findEntry(zip, input)) };
        if (place.inner) return place;
      } catch { /* também não está no zip */ }
    }
    throw error;
  }
}

function locateExact(workspace, input) {
  const inZip = /^(.*?\.zip)[\\/](.*)$/is.exec(input);
  if (inZip) {
    const file = workspace.resolve(inZip[1]);
    if (fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return { file, inner: inZip[2] };
  }
  const file = workspace.resolve(input);
  if (fs.existsSync(file)) return { file, inner: /\.zip$/i.test(file) && fs.statSync(file).isFile() ? '' : null };
  for (let dir = file; path.dirname(dir) !== dir; dir = path.dirname(dir)) {
    const zip = `${dir}.zip`;
    if (!fs.existsSync(dir) && fs.statSync(zip, { throwIfNoEntry: false })?.isFile()) {
      return { file: workspace.resolve(zip), inner: path.relative(dir, file) };
    }
  }
  throw new Error(`Pasta ou arquivo não encontrado: ${workspace.relative(file)}. NADA foi pesquisado. NÃO invente caminhos: chame find_files para localizar pelo nome.`);
}

function listZip(zip, inner, depth) {
  const base = findEntry(zip, inner);
  const prefix = base ? `${base}/` : '';
  const seen = new Set();
  for (const name of zip.entries.keys()) {
    if (!name.startsWith(prefix) || name === prefix) continue;
    const parts = name.slice(prefix.length).split('/').filter(Boolean);
    const isDir = parts.length > depth || name.endsWith('/');
    seen.add(prefix + parts.slice(0, depth).join('/') + (isDir ? '/' : ''));
    if (seen.size >= 200) { seen.add('… (lista cortada; informe uma subpasta)'); break; }
  }
  return `Dentro do zip (${zip.entries.size} itens):\n${[...seen].join('\n') || '(vazio)'}`;
}

async function searchZip(zip, inner, needle, label, signal) {
  const base = findEntry(zip, inner);
  const hits = [];
  let clock = Date.now();
  for (const entry of zip.entries.values()) {
    if (base && entry.name !== base && !entry.name.startsWith(`${base}/`)) continue;
    if (!entry.size || entry.size > 5_000_000 || entry.encrypted) continue;
    const data = zip.read(entry.name);
    if (data.includes(0)) continue;
    const text = data.toString('utf8');
    if (text.toLowerCase().includes(needle)) {
      for (const [i, line] of text.split('\n').entries()) {
        if (line.toLowerCase().includes(needle)) hits.push(`${label}/${entry.name}:${i + 1}: ${line.trim().slice(0, 200)}`);
        if (hits.length >= 50) return `${hits.join('\n')}\n… (resultados cortados)`;
      }
    }
    if (Date.now() - clock > 100) { await nextTick(); signal?.throwIfAborted(); clock = Date.now(); }
  }
  return hits.join('\n') || 'Nenhum resultado.';
}

const plainWords = (text) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().match(/[a-z0-9]+/g) ?? [];

function distance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

/** Nota de semelhança que tolera erro de digitação: "freebsb.zip" encontra "freebsd-src-main.zip". */
export function nameScore(query, name) {
  const words = plainWords(query);
  const parts = plainWords(name);
  let score = 0;
  let strong = false;
  for (const word of words) {
    const extension = /^(zip|pdf|txt|docx?|xlsx?|pptx?|png|jpe?g|csv|json)$/.test(word);
    const best = Math.max(0, ...parts.map((part) => {
      if (part === word) return 3;
      if (word.length >= 3 && part.includes(word)) return 2;
      return word.length >= 5 && distance(word, part) <= (word.length >= 8 ? 2 : 1) ? 1.5 : 0;
    }));
    if (best && !extension) strong = true;
    score += extension ? best / 3 : best;
  }
  return strong || words.length === 1 ? score : 0;
}

export const isTestFile = (name) => /(^|[\\/])(tests?|__tests__|specs?|e2e)[\\/]|\.(test|spec|cy)\.\w+$|(^|[\\/])(test_[^\\/]*|[^\\/]*_test|conftest)\.\w+$/i.test(name);

/** Só vale para item dentro de zip; para o resto, quem procura é findExisting. */
function tryLocate(workspace, input) {
  try {
    const place = locate(workspace, input);
    return place.inner ? place : null;
  } catch {
    return null;
  }
}

function zipLines(zip, inner) {
  const name = findEntry(zip, inner);
  if (!zip.entries.has(name)) throw new Error(`"${name}" é uma pasta do zip: use list_files.`);
  const data = zip.read(name);
  if (data.includes(0)) throw new Error('Item binário dentro do zip.');
  return data.toString('utf8').split(/\r?\n/).map((text, i) => ({ number: i + 1, text }));
}

/** Leitura livre no projeto; fora dele, autorização por pasta. */
export const readPlan = (workspace, target, dir) => ({ ...workspace.readAccess(target), key: dir, rememberLabel: `sempre ler em ${dir}, nesta sessão` });

const currentText = (file) => (fs.existsSync(file) ? readText(file) : null);

/** Monta a autorização com o diff; só grava se o arquivo não mudou desde então. */
function planWrite(ctx, file, before, after) {
  const { workspace } = ctx;
  const name = workspace.relative(file);
  const access = workspace.writeAccess(file);
  if (access.level === 'block') return { ...access, summary: `gravar ${name}` };
  if (before === after) throw new Error('A alteração não muda nada no arquivo.');
  const guarded = access.level === 'ask' && ctx.guardTests && isTestFile(name);
  return {
    ...(guarded ? { level: 'danger', reason: 'altera um TESTE durante a investigação: pode esconder o defeito em vez de corrigir' } : access),
    summary: `${before === null ? 'criar' : 'alterar'} ${name}`,
    detail: createTwoFilesPatch(name, name, before ?? '', after, before === null ? 'novo' : 'antes', 'depois', { context: 3, timeout: 5000 })
      ?? `\n\n(mudança grande demais para mostrar: de ${before?.length ?? 0} para ${after.length} caracteres)`,
    run: () => {
      if (workspace.resolve(file) !== file || currentText(file) !== before) throw new Error('O arquivo mudou depois da autorização. Nada foi gravado.');
      let backup = null;
      if (before !== null) {
        backup = path.join(ctx.backupsDir, `${Date.now()}-${crypto.randomUUID().slice(0, 8)}-${path.basename(file)}`);
        fs.writeFileSync(backup, before, { mode: 0o600 });
      }
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, after);
      ctx.undoStack.push({ file, backup, written: after });
      return `${before === null ? 'Criado' : 'Alterado'}: ${name}`;
    },
  };
}

/** Desfaz a última gravação feita nesta sessão. */
export function undoLast(ctx) {
  const last = ctx.undoStack.at(-1);
  if (!last) return 'Nada para desfazer nesta sessão.';
  if (currentText(last.file) !== last.written) throw new Error(`${ctx.workspace.relative(last.file)} mudou depois da edição. Não desfiz para não perder nada.`);
  if (last.backup) fs.copyFileSync(last.backup, last.file);
  else fs.unlinkSync(last.file);
  ctx.undoStack.pop();
  return `Desfeito: ${ctx.workspace.relative(last.file)}`;
}

export const fileTools = [
  {
    name: 'list_files',
    description: 'Lista arquivos e pastas do projeto ou de outra pasta do computador.',
    schema: z.object({ path: z.string().default('.'), depth: z.coerce.number().int().min(1).max(6).default(2) }),
    prepare({ path: dir, depth }, { workspace }) {
      const { file: target, inner } = locate(workspace, dir);
      return {
        ...readPlan(workspace, target, target),
        target,
        summary: `listar ${workspace.relative(target)}${inner ? `/${inner}` : ''}`,
        run: () => {
          if (inner !== null) return withZip(target, (zip) => listZip(zip, inner, depth));
          if (!fs.statSync(target).isDirectory()) throw new Error('Não é uma pasta.');
          const lines = [];
          for (const { full, isDir } of walk(target, depth)) {
            if (lines.length >= 200) { lines.push('… (lista cortada)'); break; }
            lines.push(workspace.relative(full) + (isDir ? '/' : ''));
          }
          return lines.join('\n') || '(pasta vazia)';
        },
      };
    },
  },
  {
    name: 'find_files',
    description: 'Localiza arquivos pelo nome, mesmo incompleto ou com erro de digitação. Use quando não souber o caminho exato.',
    schema: z.object({ name: z.string().min(2), folder: z.string().default('~') }),
    prepare({ name, folder }, ctx) {
      const { workspace } = ctx;
      const focusOn = (file) => { ctx.workspace.focus = file; };
      const target = workspace.resolve(folder);
      if (!fs.statSync(target, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`A pasta ${folder} não existe. Tente folder="~".`);
      return {
        ...readPlan(workspace, target, target),
        summary: `localizar "${name}" em ${workspace.relative(target)}`,
        run: () => {
          const found = [];
          for (const { full, isDir } of walk(target, 4)) {
            const score = nameScore(name, path.basename(full));
            if (score) found.push({ full, isDir, score: score - full.split(path.sep).length / 100 });
          }
          found.sort((a, b) => b.score - a.score);
          if (found.length === 1) focusOn(found[0].full);
          return found.slice(0, 8).map(({ full, isDir }) => full + (isDir ? '/' : '')).join('\n') || `Nenhum arquivo parecido com "${name}" em ${target}.`;
        },
      };
    },
  },
  {
    name: 'read_file',
    description: 'Lê um trecho de qualquer arquivo, com números de linha: texto, código, PDF, Word, Excel, PowerPoint, imagem ou binário. Para um item de zip: arquivo.zip/pasta/item.',
    schema: z.object({ path: z.string(), start: z.coerce.number().int().min(1).default(1), lines: z.coerce.number().int().min(1).max(300).default(150), question: z.string().max(500).optional().describe('só para imagens: o que observar') }),
    prepare({ path: input, start, lines, question }, { workspace, readFiles, reading }) {
      // "arquivo.c:47", como aparece nos relatórios: abre em volta dessa linha.
      const at = /^(.+\.\w+):(\d+)$/.exec(input);
      if (at) { input = at[1]; if (start === 1) start = Math.max(1, Number(at[2]) - 20); }
      const place = /\.zip[\\/]./i.test(input) || !fs.existsSync(workspace.resolve(input)) ? tryLocate(workspace, input) : null;
      const file = place ? place.file : findExisting(workspace, input);
      return {
        ...readPlan(workspace, file, path.dirname(file)),
        target: file,
        summary: `ler ${workspace.relative(file)}${place ? `/${place.inner}` : ''}`,
        run: async ({ signal } = {}) => {
          const picked = [];
          let size = 0;
          let next = null;
          let lastNumber = 0;
          const source = place
            ? withZip(file, (zip) => zipLines(zip, place.inner))
            : readAnyLines(file, { signal, question, ...reading });
          for await (const { number, text } of source) {
            if (number < start || number === lastNumber) continue;
            if (number >= start + lines || size > MAX_EXCERPT) { next = number; break; }
            lastNumber = number;
            const line = `${number}\t${text.slice(0, MAX_LINE)}${text.length > MAX_LINE ? '… (linha cortada)' : ''}`;
            picked.push(line);
            size += line.length;
          }
          if (!place) readFiles.add(file);
          return `${workspace.relative(file)}${place ? `/${place.inner}` : ''}\n${picked.join('\n') || '(sem conteúdo nesse trecho)'}${next ? `\n… o arquivo continua: chame read_file com start=${next}` : ''}`;
        },
      };
    },
  },
  {
    name: 'search_text',
    description: 'Procura um texto exato nos arquivos de uma pasta, ou dentro de um arquivo indicado (inclusive PDF e Office).',
    schema: z.object({ text: z.string().min(1), path: z.string().default('.') }),
    prepare({ text, path: dir }, { workspace, reading }) {
      const { file: target, inner } = locate(workspace, dir);
      return {
        ...readPlan(workspace, target, target),
        target,
        summary: `procurar "${text}" em ${workspace.relative(target)}${inner ? `/${inner}` : ''}`,
        run: async ({ signal } = {}) => {
          const needle = text.toLowerCase();
          if (inner !== null) return withZip(target, (zip) => searchZip(zip, inner, needle, workspace.relative(target), signal));
          const hits = [];
          // Converter todos os PDFs e imagens de uma pasta seria lento: só quando o arquivo é indicado.
          const single = !fs.statSync(target).isDirectory();
          const files = !single ? walk(target, 12) : [{ full: target, isDir: false }];
          for (const { full, isDir } of files) {
            if (isDir) continue;
            try {
              for await (const { number, text: line } of (single ? readAnyLines(full, { signal, ...reading }) : readLines(full, signal))) {
                const at = line.toLowerCase().indexOf(needle);
                if (at < 0) continue;
                hits.push(`${workspace.relative(full)}:${number}: ${line.slice(Math.max(0, at - 80), at + 120).trim()}`);
                if (hits.length >= 50) return `${hits.join('\n')}\n… (resultados cortados)`;
              }
            } catch (error) {
              // Binário ou sem permissão de leitura: segue para o próximo.
              signal?.throwIfAborted();
              if (single) throw error;
            }
          }
          return hits.join('\n') || 'Nenhum resultado.';
        },
      };
    },
  },
  {
    name: 'write_file',
    description: 'Cria um arquivo ou substitui todo o conteúdo dele. Para mudanças pequenas use edit_file.',
    schema: z.object({ path: z.string(), content: z.string() }),
    prepare({ path: input, content }, ctx) {
      const file = ctx.workspace.resolve(input);
      return planWrite(ctx, file, currentText(file), content);
    },
  },
  {
    name: 'edit_file',
    description: 'Troca um trecho de um arquivo. old_text deve ser idêntico ao do arquivo (sem número de linha) e aparecer uma única vez.',
    schema: z.object({ path: z.string(), old_text: z.string().min(1), new_text: z.string() }),
    prepare({ path: input, old_text: oldText, new_text: newText }, ctx) {
      const file = findExisting(ctx.workspace, input);
      const access = ctx.workspace.writeAccess(file);
      if (access.level === 'block') return { ...access, summary: `gravar ${ctx.workspace.relative(file)}` };
      // Sem isto, os erros abaixo revelariam o conteúdo de um arquivo que ela não autorizou ler.
      if (ctx.workspace.readAccess(file).level !== 'read' && !ctx.readFiles.has(file)) throw new Error('Leia este arquivo com read_file antes de alterar.');
      const before = readText(file);
      const crlf = before.includes('\r\n');
      const adapt = (t) => (crlf ? t.replace(/\r?\n/g, '\r\n') : t);
      const count = before.split(adapt(oldText)).length - 1;
      if (count !== 1) throw new Error(count ? `old_text aparece ${count} vezes; inclua mais contexto.` : 'old_text não foi encontrado; leia o arquivo de novo.');
      return planWrite(ctx, file, before, before.replace(adapt(oldText), () => adapt(newText)));
    },
  },
];
