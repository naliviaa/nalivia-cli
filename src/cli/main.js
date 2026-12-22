import fs from 'node:fs';
import { text as readAll } from 'node:stream/consumers';
import pkg from '../../package.json' with { type: 'json' };
import { Agent } from '../agent/agent.js';
import { ensureDirs, getPaths, loadConfig, parseConfig } from '../config/config.js';
import { Ollama } from '../llm/ollama.js';
import { AuditLog } from '../logging/audit.js';
import { Memory } from '../memory/store.js';
import { Workspace } from '../permissions/paths.js';
import { Permissions } from '../permissions/permissions.js';
import { ToolRegistry } from '../tools/registry.js';
import { Sources } from '../web/sources.js';
import { HELP, parseCliArgs } from './args.js';
import { startRepl } from './repl.js';
import { falseClaimNote, formatAudits, formatSources, originNote, sanitize, unverifiedNote } from './ui.js';

export function createApp({ options, paths, llm }) {
  ensureDirs(paths);
  const saved = loadConfig(paths.configFile);
  const config = options.model ? parseConfig({ ...saved, model: options.model }) : saved;
  const audit = new AuditLog(paths.auditFile);
  const memory = new Memory(paths.dbFile);
  const engine = llm ?? new Ollama(config);
  const ctx = {
    config, memory,
    workspace: new Workspace(options.dir ?? process.cwd(), config.extraDirs, [paths.config, paths.data]),
    sources: new Sources(),
    backupsDir: paths.backups,
    reportsDir: paths.reports,
    audits: [],
    lastPage: null,
    undoStack: [],
    readFiles: new Set(),
    reading: { cache: {}, describeImage: (...args) => engine.describeImage(...args) },
    lastCommand: null,
    guardTests: false,
  };
  const permissions = new Permissions({ audit });
  const registry = new ToolRegistry({ ctx, permissions, audit });
  const agent = new Agent({ llm: engine, registry, config, ctx, useTools: !options.chat });
  return { config, paths, audit, memory, ctx, permissions, registry, llm: engine, agent, version: pkg.version };
}

async function runOnce(app, prompt) {
  const controller = new AbortController();
  process.once('SIGINT', () => controller.abort());
  const { answer, searched, toolsUsed } = await app.agent.run(prompt, { signal: controller.signal });
  console.log(sanitize(answer));
  const { sources } = app.ctx;
  console.error(`\n${[formatAudits(app.ctx.audits), formatSources(sources), falseClaimNote(answer, app.ctx.undoStack.length), unverifiedNote(searched, sources), originNote({ toolsUsed, sources })].filter(Boolean).join('\n')}`);
}

/** Devolve o código de saída: 0 sucesso, 1 erro. */
export async function main(argv) {
  let app;
  try {
    const options = parseCliArgs(argv);
    if (options.help) { console.log(HELP); return 0; }
    if (options.version) { console.log(pkg.version); return 0; }
    if (options.prompt === undefined && !process.stdin.isTTY) throw new Error('Sem terminal interativo. Use: nalivia -p "pergunta"');
    app = createApp({ options, paths: getPaths() });
    await app.llm.ensureRunning(app.paths.ollamaLog);
    if (options.prompt === undefined) { await startRepl(app); return 0; }
    // Só lê a entrada padrão quando ela é mesmo um pipe ou arquivo.
    const stdin = fs.fstatSync(0);
    const piped = stdin.isFIFO() || stdin.isFile() ? (await readAll(process.stdin)).slice(0, 12_000) : '';
    await runOnce(app, piped ? `${options.prompt}\n\nEntrada recebida:\n${piped}` : options.prompt);
    return 0;
  } catch (error) {
    if (error.name === 'AbortError') { console.error('Cancelado.'); return 130; }
    const usage = String(error.code).startsWith('ERR_PARSE_ARGS');
    console.error(`Erro: ${sanitize(error.message)}${usage ? '\nVeja as opções com: nalivia --help' : ''}`);
    return 1;
  } finally {
    app?.memory.close();
  }
}
