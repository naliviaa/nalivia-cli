import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createTwoFilesPatch } from 'diff';
import { z } from 'zod';
import { isSensitiveName } from '../permissions/paths.js';
import { readAnyLines, readLines, readText } from './text.js';

const IGNORED = new Set(['node_modules', '.git', 'dist', 'build', 'coverage', '.venv', 'venv', '__pycache__', '.next', '.cache', 'test-results', 'playwright-report']);
const MAX_EXCERPT = 6000;
const MAX_LINE = 2000;

const MAX_WALK = 20_000;

/** Percorre a pasta sem seguir links e sem mostrar arquivos sensíveis. */
function* walk(dir, depth, budget = { left: MAX_WALK }) {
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
  if (!workspace.isInside(file)) throw new Error(`Arquivo não encontrado: ${file}`);
  const name = path.basename(file).toLowerCase();
  const similar = [];
  for (const { full, isDir } of walk(workspace.root, 8)) {
    if (!isDir && path.basename(full).toLowerCase() === name) similar.push(full);
    if (similar.length === 5) break;
  }
  if (similar.length === 1) return similar[0];
  throw new Error(`Arquivo não encontrado: ${workspace.relative(file)}. ${similar.length ? `Você quis dizer: ${similar.map((f) => workspace.relative(f)).join(', ')}?` : 'Use list_files para ver os caminhos.'}`);
}

export const isTestFile = (name) => /(^|[\\/])(tests?|__tests__|specs?|e2e)[\\/]|\.(test|spec|cy)\.\w+$|(^|[\\/])(test_[^\\/]*|[^\\/]*_test|conftest)\.\w+$/i.test(name);

/** Leitura livre no projeto; fora dele, autorização por pasta. */
const readPlan = (workspace, target, dir) => ({ ...workspace.readAccess(target), key: dir, rememberLabel: `sempre ler em ${dir}, nesta sessão` });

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
      const target = workspace.resolve(dir);
      return {
        ...readPlan(workspace, target, target),
        summary: `listar ${workspace.relative(target)}`,
        run: () => {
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
    name: 'read_file',
    description: 'Lê um trecho de qualquer arquivo, com números de linha: texto, código, PDF, Word, Excel, PowerPoint, imagem ou binário.',
    schema: z.object({ path: z.string(), start: z.coerce.number().int().min(1).default(1), lines: z.coerce.number().int().min(1).max(300).default(150), question: z.string().max(500).optional().describe('só para imagens: o que observar') }),
    prepare({ path: input, start, lines, question }, { workspace, readFiles, reading }) {
      const file = findExisting(workspace, input);
      return {
        ...readPlan(workspace, file, path.dirname(file)),
        summary: `ler ${workspace.relative(file)}`,
        run: async ({ signal } = {}) => {
          const picked = [];
          let size = 0;
          let next = null;
          let lastNumber = 0;
          for await (const { number, text } of readAnyLines(file, { signal, question, ...reading })) {
            if (number < start || number === lastNumber) continue;
            if (number >= start + lines || size > MAX_EXCERPT) { next = number; break; }
            lastNumber = number;
            const line = `${number}\t${text.slice(0, MAX_LINE)}${text.length > MAX_LINE ? '… (linha cortada)' : ''}`;
            picked.push(line);
            size += line.length;
          }
          readFiles.add(file);
          return `${workspace.relative(file)}\n${picked.join('\n') || '(sem conteúdo nesse trecho)'}${next ? `\n… o arquivo continua: chame read_file com start=${next}` : ''}`;
        },
      };
    },
  },
  {
    name: 'search_text',
    description: 'Procura um texto exato nos arquivos de uma pasta, ou dentro de um arquivo indicado (inclusive PDF e Office).',
    schema: z.object({ text: z.string().min(1), path: z.string().default('.') }),
    prepare({ text, path: dir }, { workspace, reading }) {
      const target = workspace.resolve(dir);
      return {
        ...readPlan(workspace, target, target),
        summary: `procurar "${text}" em ${workspace.relative(target)}`,
        run: async ({ signal } = {}) => {
          const needle = text.toLowerCase();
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
