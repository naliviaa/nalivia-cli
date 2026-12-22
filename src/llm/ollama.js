import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

/** Lê um corpo NDJSON (um JSON por linha), mesmo com linhas partidas entre pacotes. */
export async function* readNdjson(body) {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) if (line.trim()) yield JSON.parse(line);
  }
  buffer += decoder.decode();
  if (buffer.trim()) yield JSON.parse(buffer);
}

export class Ollama {
  constructor(config) {
    this.config = config;
    this.url = config.ollamaUrl.replace(/\/+$/, '');
  }

  async isUp() {
    try {
      return (await fetch(`${this.url}/api/version`, { signal: AbortSignal.timeout(2000) })).ok;
    } catch {
      return false;
    }
  }

  /** Sobe o servidor local se ele estiver parado. */
  async ensureRunning(logFile) {
    if (await this.isUp()) return;
    const { hostname } = new URL(this.url);
    const local = ['127.0.0.1', 'localhost', '[::1]'].includes(hostname);
    if (local && this.config.autoStartOllama) {
      const log = fs.openSync(logFile, 'a', 0o600);
      const child = spawn('ollama', ['serve'], {
        detached: true,
        windowsHide: true,
        stdio: ['ignore', log, log],
        env: { ...process.env, OLLAMA_HOST: new URL(this.url).host, OLLAMA_NO_CLOUD: '1' },
      });
      let failed = false;
      child.once('error', () => { failed = true; });
      child.unref();
      fs.closeSync(log);
      for (let i = 0; i < 40 && !failed; i += 1) {
        if (await this.isUp()) return;
        await sleep(250);
      }
    }
    throw new Error(`Ollama não respondeu em ${this.url}. Instale em https://ollama.com e rode "ollama serve".`);
  }

  async listModels() {
    const response = await fetch(`${this.url}/api/tags`, { signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`Ollama respondeu HTTP ${response.status}`);
    return (await response.json()).models.map((m) => ({ name: m.name, size: m.size }));
  }

  /** Descreve uma imagem com o modelo de visão, também local. */
  async describeImage(base64, question, signal) {
    const { visionModel } = this.config;
    const response = await fetch(`${this.url}/api/chat`, {
      method: 'POST',
      signal,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: visionModel,
        messages: [{ role: 'user', images: [base64], content: `Descreva a imagem em português, em poucas frases, e transcreva os textos visíveis. Não invente o que não der para ver. ${question}` }],
        stream: true,
        think: false,
        keep_alive: '2m',
        options: { num_ctx: 8192, num_predict: 600, temperature: 0.1 },
      }),
    });
    if (response.status === 404) throw new Error(`Para ler imagens, baixe o modelo de visão: ollama pull ${visionModel}`);
    if (!response.ok) throw new Error(`Não consegui ler a imagem (Ollama HTTP ${response.status}): ${(await response.text()).slice(0, 200)}`);
    let text = '';
    for await (const part of readNdjson(response.body)) {
      if (part.error) throw new Error(`Ollama: ${part.error}`);
      text += part.message?.content ?? '';
    }
    return `[descrição feita pelo modelo ${visionModel}; pode conter erros]\n${text.trim()}`;
  }

  /** Envia a conversa e devolve a mensagem completa, avisando a cada pedaço de texto. */
  async chat({ messages, tools = [], signal, onToken = () => {} }) {
    const response = await fetch(`${this.url}/api/chat`, {
      method: 'POST',
      signal,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: this.config.model,
        messages: messages.map(({ internal, ...message }) => message),
        ...(tools.length ? { tools } : {}),
        stream: true,
        think: this.config.think,
        keep_alive: '30m',
        options: { num_ctx: this.config.contextTokens, temperature: this.config.temperature },
      }),
    });
    if (!response.ok) {
      const text = await response.text();
      let detail = text;
      try { detail = JSON.parse(text).error ?? text; } catch { /* não era JSON */ }
      const hint = response.status === 404 ? ` Baixe com: ollama pull ${this.config.model}` : '';
      throw new Error(`Ollama: ${detail}.${hint}`);
    }
    const message = { role: 'assistant', content: '' };
    const toolCalls = [];
    let stats = null;
    for await (const part of readNdjson(response.body)) {
      if (part.error) throw new Error(`Ollama: ${part.error}`);
      if (part.message?.content) {
        message.content += part.message.content;
        onToken(part.message.content);
      }
      if (part.message?.tool_calls) toolCalls.push(...part.message.tool_calls);
      if (part.done) stats = part;
    }
    if (!stats) throw new Error('Ollama encerrou a resposta antes do fim.');
    if (toolCalls.length) message.tool_calls = toolCalls;
    return {
      message,
      stats: {
        promptTokens: stats.prompt_eval_count ?? 0,
        outputTokens: stats.eval_count ?? 0,
        tokensPerSecond: stats.eval_duration ? stats.eval_count / (stats.eval_duration / 1e9) : 0,
      },
    };
  }
}
