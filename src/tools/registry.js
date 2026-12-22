import { z } from 'zod';
import { auditTools } from './audit.js';
import { commandTools } from './command.js';
import { fileTools } from './files.js';
import { memoryTools } from './memory.js';
import { webTools } from './web.js';

const MAX_RESULT = 7000;

export class ToolRegistry {
  constructor({ ctx, permissions, audit, tools = [...fileTools, ...auditTools, ...commandTools, ...webTools, ...memoryTools] }) {
    Object.assign(this, { ctx, permissions, audit });
    this.tools = new Map(tools.map((tool) => [tool.name, tool]));
  }

  definitions() {
    return [...this.tools.values()].map(({ name, description, schema }) => {
      const { $schema, additionalProperties, ...parameters } = z.toJSONSchema(schema, { io: 'input' });
      return { type: 'function', function: { name, description, parameters } };
    });
  }

  /** Validar → pedir permissão → executar. Erros voltam como texto para o modelo corrigir. */
  async execute(name, rawArgs, { signal, onStart = () => {} } = {}) {
    const tool = this.tools.get(name);
    if (!tool) return { ok: false, content: `Ferramenta inexistente: ${name}. Disponíveis: ${[...this.tools.keys()].join(', ')}` };
    try {
      const parsed = tool.schema.safeParse(rawArgs ?? {});
      if (!parsed.success) return { ok: false, content: `Argumentos inválidos:\n${z.prettifyError(parsed.error)}` };
      const plan = tool.prepare(parsed.data, this.ctx);
      onStart(plan.summary);
      const decision = await this.permissions.authorize(name, plan);
      if (!decision.allowed) return { ok: false, denied: true, content: `NÃO EXECUTADO: ${decision.reason}. Não tente contornar.` };
      signal?.throwIfAborted();
      const content = String(await plan.run({ signal }));
      if (plan.target) this.ctx.workspace.focus = plan.target;
      this.audit.write('ferramenta', { tool: name, action: plan.summary, ok: true });
      return { ok: true, content: content.length > MAX_RESULT ? `${content.slice(0, MAX_RESULT)}\n… (cortado)` : content };
    } catch (error) {
      if (signal?.aborted) throw error;
      this.audit.write('ferramenta', { tool: name, ok: false, error: error.message });
      return { ok: false, content: `ERRO: ${error.message}` };
    }
  }
}
