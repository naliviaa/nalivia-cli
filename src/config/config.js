import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';

const isCloud = (name) => /[:-]cloud$/i.test(name);

const schema = z.object({
  model: z.string().min(1)
    .refine((m) => !isCloud(m), 'modelos "cloud" enviam seus dados para fora do computador')
    .default('granite4:tiny-h'),
  visionModel: z.string().min(1)
    .refine((m) => !isCloud(m), 'modelos "cloud" enviam seus dados para fora do computador')
    .default('qwen3.5:4b'),
  ollamaUrl: z.url().default('http://127.0.0.1:11434'),
  autoStartOllama: z.boolean().default(true),
  contextTokens: z.number().int().min(2048).max(262144).default(8192),
  temperature: z.number().min(0).max(2).default(0.2),
  think: z.boolean().default(false),
  maxSteps: z.number().int().min(1).max(50).default(15),
  commandTimeoutSeconds: z.number().int().min(1).max(3600).default(180),
  searxngUrl: z.url().nullable().default(null),
  extraDirs: z.array(z.string()).default([]),
}).strict();

/** Pastas de configuração e dados, sempre FORA do projeto. */
export function getPaths(env = process.env, platform = process.platform) {
  let config, data;
  if (env.NALIVIA_HOME) {
    config = data = path.resolve(env.NALIVIA_HOME);
  } else if (platform === 'win32') {
    config = path.join(env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming'), 'nalivia');
    data = path.join(env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'nalivia');
  } else {
    config = path.join(env.XDG_CONFIG_HOME ?? path.join(os.homedir(), '.config'), 'nalivia');
    data = path.join(env.XDG_DATA_HOME ?? path.join(os.homedir(), '.local', 'share'), 'nalivia');
  }
  return {
    config,
    data,
    configFile: path.join(config, 'config.json'),
    dbFile: path.join(data, 'memoria.db'),
    auditFile: path.join(data, 'acoes.jsonl'),
    backups: path.join(data, 'backups'),
    reports: path.join(data, 'relatorios'),
    ollamaLog: path.join(data, 'ollama.log'),
  };
}

export function ensureDirs(paths) {
  for (const dir of [paths.config, paths.data, paths.backups]) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
}

export function parseConfig(raw) {
  const result = schema.safeParse(raw);
  if (!result.success) throw new Error(`Configuração inválida:\n${z.prettifyError(result.error)}`);
  return result.data;
}

export function loadConfig(file) {
  let raw = {};
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw new Error(`Não consegui ler ${file}: ${error.message}`);
  }
  return parseConfig(raw);
}

export function saveConfig(file, config) {
  fs.writeFileSync(file, `${JSON.stringify(parseConfig(config), null, 2)}\n`, { mode: 0o600 });
}
