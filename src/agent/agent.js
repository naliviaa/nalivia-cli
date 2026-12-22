import { fitContext, estimateTokens } from './context.js';
import { buildSystemPrompt } from './prompt.js';
import { detectSpecialist, nextPush } from './specialist.js';
import { auditTarget } from './target.js';

/** Modelos pequenos às vezes escrevem a chamada como texto. Só aceita se a mensagem inteira for a chamada. */
export function parseTextToolCall(content, names) {
  const text = content.trim().replace(/^<tool_call>\s*|\s*<\/tool_call>$/g, '').replace(/^```(?:json)?\s*|\s*```$/g, '');
  if (!text.startsWith('{')) return null;
  try {
    const { name, arguments: args = {} } = JSON.parse(text);
    return names.includes(name) && typeof args === 'object' ? [{ function: { name, arguments: args } }] : null;
  } catch {
    return null;
  }
}

export class Agent {
  constructor({ llm, registry, config, ctx, useTools = true, ui = {} }) {
    Object.assign(this, { llm, registry, config, ctx, useTools, ui });
    this.messages = [];
  }

  /** Executa uma rodada: modelo → ferramentas → modelo, até a resposta final. */
  async run(input, { signal } = {}) {
    const { ui, ctx, config } = this;
    const tools = this.useTools ? this.registry.definitions() : [];
    const names = tools.map((t) => t.function.name);
    const system = { role: 'system', content: buildSystemPrompt({ workspace: ctx.workspace, facts: ctx.memory.listFacts(ctx.workspace.root, 10), tools: this.useTools }) };
    const budget = config.contextTokens - 1024 - estimateTokens([system]) - Math.ceil(JSON.stringify(tools).length / 4);
    ctx.sources.startTurn();
    ctx.sources.addFromUser(input);

    const specialist = this.useTools ? detectSpecialist(input) : null;
    if (specialist) ui.onSpecialist?.(specialist.name);
    // O roteiro vai junto da pergunta (não nas instruções fixas) para o Ollama reaproveitar o que já processou.
    const focus = specialist && ctx.focus ? ` Arquivo em foco na conversa: ${ctx.focus}` : '';
    const guide = specialist ? `\n\n[Método: ${specialist.steps}${focus}]` : '';
    const turn = [{ role: 'user', content: input + guide }];
    const results = [];
    const startEdits = ctx.undoStack.length;
    let pushes = 0;
    let askedPage = false;
    const repeated = new Map();
    let toolsUsed = 0;
    let forceAnswer = false;

    // Em pedidos de segurança com alvo conhecido, o código dá o primeiro passo em vez de torcer para o modelo acertar.
    const target = specialist?.name === 'segurança' ? auditTarget(input, ctx) : null;
    if (target) {
      const args = { path: target };
      const result = await this.registry.execute('audit_code', args, { signal, onStart: ui.onToolStart });
      ui.onToolEnd?.('audit_code', result);
      results.push({ name: 'audit_code', ...result });
      toolsUsed += 1;
      turn.push({ role: 'assistant', content: '', tool_calls: [{ function: { name: 'audit_code', arguments: args } }] }, { role: 'tool', tool_name: 'audit_code', content: result.content });
    }

    for (let step = 1; ; step += 1) {
      const last = forceAnswer || step > config.maxSteps;
      const history = fitContext([...this.messages, ...turn], Math.max(budget, 512));
      const request = last
        ? [system, ...history, { role: 'user', content: 'Limite de passos atingido. Sem usar ferramentas, relate o que descobriu e o que ficou pendente.' }]
        : [system, ...history];
      ui.onThinking?.();
      const { message, stats } = await this.llm.chat({ messages: request, tools: last ? [] : tools, signal, onToken: ui.onToken });
      ui.onMessageEnd?.();
      if (!last && !message.tool_calls) {
        const calls = parseTextToolCall(message.content, names);
        if (calls) { message.tool_calls = calls; message.content = ''; }
      }
      if (last) delete message.tool_calls;
      turn.push(message);
      const push = !message.tool_calls && !last && this.useTools && pushes < 2
        ? nextPush({ results, sources: ctx.sources, askedPage, wrote: ctx.undoStack.length > startEdits }) : null;
      if (push) {
        pushes += 1;
        if (results.at(-1).ok) askedPage = true;
        ui.onRetry?.();
        turn.push({ role: 'user', content: push, internal: true });
        continue;
      }
      if (!message.tool_calls) {
        turn[0].content = input;
        this.messages.push(...turn);
        return { answer: message.content, searched: results.some((r) => r.name === 'web_search'), toolsUsed, stats, turn };
      }
      for (const { function: call } of message.tool_calls) {
        const key = `${call.name}:${JSON.stringify(call.arguments)}`;
        const { seen = 0, previous } = repeated.get(key) ?? {};
        let result;
        if (seen >= 2 && previous.ok === false) {
          result = { ok: false, content: 'Esta mesma chamada já falhou duas vezes. Mude de abordagem ou responda.' };
          if (seen >= 3) forceAnswer = true;
        } else if (seen >= 4) {
          result = { ok: false, content: 'Chamada repetida demais. Responda com o que já sabe.' };
          forceAnswer = true;
        } else {
          result = await this.registry.execute(call.name, call.arguments, { signal, onStart: ui.onToolStart });
          toolsUsed += 1;
        }
        repeated.set(key, { seen: seen + 1, previous: result });
        results.push({ name: call.name, ...result });
        ui.onToolEnd?.(call.name, result);
        turn.push({ role: 'tool', tool_name: call.name, content: result.content });
      }
    }
  }
}
