import { z } from 'zod';

export const memoryTools = [
  {
    name: 'remember',
    description: 'Guarda uma decisão ou informação duradoura sobre o projeto. Use só quando a usuária pedir.',
    schema: z.object({ content: z.string().min(3).max(500), kind: z.enum(['nota', 'decisao', 'preferencia']).default('nota') }),
    prepare: ({ content, kind }, ctx) => ({
      level: 'ask',
      summary: `memorizar (${kind}): ${content}`,
      run: () => `Memorizado com o número ${ctx.memory.addFact(ctx.workspace.root, content, kind)}.`,
    }),
  },
  {
    name: 'search_memory',
    description: 'Procura em conversas anteriores e memórias deste projeto.',
    schema: z.object({ text: z.string().min(2) }),
    prepare: ({ text }, ctx) => ({
      level: 'read',
      summary: `procurar na memória "${text}"`,
      run: () => ctx.memory.search(ctx.workspace.root, text).map((r) => `[${r.source} ${r.id}] ${r.excerpt}`).join('\n') || 'Nada encontrado.',
    }),
  },
];
