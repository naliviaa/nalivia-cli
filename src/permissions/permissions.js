/**
 * Decide se uma ação pode acontecer. O modelo nunca participa desta decisão.
 * Níveis: read (livre) · ask (pergunta) · danger (exige digitar "sim") · block (nunca).
 */
export class Permissions {
  constructor({ confirm = null, audit }) {
    this.confirm = confirm;
    this.audit = audit;
    this.sessionAllowed = new Set();
  }

  async authorize(tool, plan) {
    const decision = await this.#decide(tool, plan);
    this.audit.write('permissao', { tool, action: plan.summary, level: plan.level, allowed: decision.allowed, reason: decision.reason });
    return decision;
  }

  async #decide(tool, plan) {
    if (plan.level === 'read') return { allowed: true, reason: 'leitura' };
    if (plan.level === 'block') return { allowed: false, reason: plan.reason ?? 'bloqueado' };
    const key = plan.key ? `${tool}:${plan.key}` : null;
    if (plan.level === 'ask' && key && this.sessionAllowed.has(key)) return { allowed: true, reason: 'autorizado nesta sessão' };
    if (!this.confirm) return { allowed: false, reason: 'sem terminal interativo para autorizar' };
    const answer = await this.confirm({ ...plan, canRemember: plan.level === 'ask' && Boolean(key) });
    if (answer === 'always' && plan.level === 'ask' && key) this.sessionAllowed.add(key);
    const allowed = answer === 'yes' || (answer === 'always' && plan.level === 'ask');
    return { allowed, reason: allowed ? 'autorizado' : 'a usuária recusou' };
  }
}
