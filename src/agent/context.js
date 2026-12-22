/** Estimativa grosseira: ~3 caracteres por token em português e código. */
const size = (message) => Math.ceil((message.content.length + JSON.stringify(message.tool_calls ?? '').length) / 3) + 8;
export const estimateTokens = (messages) => messages.reduce((sum, m) => sum + size(m), 0);

/**
 * Faz a conversa caber no limite sem alterar o histórico original:
 * remove rodadas antigas inteiras e depois encurta resultados antigos de ferramentas.
 */
export function fitContext(messages, budget) {
  let result = messages;
  const nextTurn = () => result.findIndex((m, i) => i > 0 && m.role === 'user' && !m.internal);
  while (estimateTokens(result) > budget && nextTurn() > 0) result = result.slice(nextTurn());
  if (estimateTokens(result) <= budget) return result;

  result = result.map((m) => ({ ...m }));
  const tools = result.filter((m) => m.role === 'tool');
  for (const [index, message] of tools.entries()) {
    if (estimateTokens(result) <= budget) return result;
    const limit = index < tools.length - 2 ? 200 : 2500;
    if (message.content.length > limit) message.content = `${message.content.slice(0, limit)}\n… (resultado resumido)`;
  }
  // Último recurso: descarta os passos mais antigos da rodada, mantendo a pergunta.
  while (estimateTokens(result) > budget) {
    const second = result.findIndex((m, i) => i > 1 && m.role === 'assistant');
    if (second < 0) break;
    result = [result[0], ...result.slice(second)];
  }
  return result;
}
