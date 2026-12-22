import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/cli/main.js';
import { getPaths } from '../src/config/config.js';

export function tempDir(t, beforeRemove = () => {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nalivia-')));
  t.after(() => {
    // O Windows não apaga arquivos abertos: feche tudo antes.
    beforeRemove();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  return dir;
}

/** Modelo falso: devolve respostas combinadas, sem precisar do Ollama. */
export function fakeLlm(replies) {
  const requests = [];
  return {
    requests,
    async chat(request) {
      requests.push(structuredClone({ messages: request.messages, tools: request.tools }));
      const next = replies.shift() ?? { content: 'fim' };
      return { message: { role: 'assistant', content: '', ...next }, stats: { tokensPerSecond: 1 } };
    },
  };
}

export const call = (name, args) => ({ tool_calls: [{ function: { name, arguments: args } }] });

export function setup(t, { replies = [], confirm } = {}) {
  let app;
  const base = tempDir(t, () => app?.memory.close());
  const project = path.join(base, 'projeto');
  fs.mkdirSync(project);
  const llm = fakeLlm(replies);
  app = createApp({ options: { dir: project }, paths: getPaths({ NALIVIA_HOME: path.join(base, 'home') }), llm });
  app.permissions.confirm = confirm ?? null;
  return { app, project, base, llm };
}
