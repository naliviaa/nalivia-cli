import { saveConfig, loadConfig, parseConfig } from '../config/config.js';
import { undoLast } from '../tools/files.js';
import { bold, dim, sanitize } from './ui.js';

export const COMMANDS_HELP = `Comandos:
  /ajuda                    mostra esta lista
  /modo chat|agente         chat é mais rápido; agente usa ferramentas
  /modelos                  lista os modelos instalados
  /modelo <nome>            troca o modelo e salva a escolha
  /testes [comando]         roda os testes, investiga falhas e confere de novo
  /auditar [caminho]        procura vulnerabilidades em pasta, arquivo ou .zip
  /desfazer                 desfaz a última edição de arquivo da sessão
  /nova                     começa outra conversa
  /historico                conversas deste projeto
  /retomar <n>              continua uma conversa
  /buscar <texto>           procura em conversas e memórias
  /lembrar <texto>          guarda uma informação do projeto
  /memorias                 lista o que foi guardado
  /esquecer <n>             apaga uma memória
  /apagar <n>|tudo          apaga uma conversa ou toda a memória
  /acoes                    últimas ações registradas
  /sair                     encerra`;

const number = (arg) => {
  if (!/^\d+$/.test(arg)) throw new Error('Informe o número do item.');
  return Number(arg);
};

/** Executa um comando que começa com "/". Devolve o texto a mostrar ou uma ação. */
export async function runSlashCommand(line, app, session) {
  const [name, ...rest] = line.slice(1).trim().split(/\s+/);
  const arg = rest.join(' ');
  const { memory, ctx, agent, config, paths } = app;
  const project = ctx.workspace.root;

  switch (name) {
    case 'ajuda': case 'help': return { text: COMMANDS_HELP };
    case 'sair': case 'exit': return { exit: true };
    case 'modo':
      if (!['chat', 'agente'].includes(arg)) throw new Error('Use /modo chat ou /modo agente.');
      agent.useTools = arg === 'agente';
      return { text: `Modo ${arg}.` };
    case 'modelos': {
      const models = await app.llm.listModels();
      return { text: models.map((m) => `${m.name === config.model ? '●' : ' '} ${m.name} ${dim(`${(m.size / 1e9).toFixed(1)} GB`)}`).join('\n') || 'Nenhum modelo instalado.' };
    }
    case 'modelo': {
      const { model } = parseConfig({ ...config, model: arg });
      if (!(await app.llm.listModels()).some((m) => m.name === model)) throw new Error(`Modelo não instalado. Rode: ollama pull ${model}`);
      config.model = model;
      saveConfig(paths.configFile, { ...loadConfig(paths.configFile), model });
      return { text: `Usando ${model}.` };
    }
    case 'testes': return { diagnose: arg || null };
    case 'auditar': return { ask: `Use audit_code para procurar vulnerabilidades em ${arg || '.'} e explique os principais achados.` };
    case 'desfazer': return { text: undoLast(ctx) };
    case 'nova':
      ctx.workspace.focus = null;
      ctx.lastPage = null;
      agent.messages = [];
      session.conversationId = null;
      return { text: 'Nova conversa.' };
    case 'historico':
      return { text: memory.listConversations(project).map((c) => `${bold(c.id)}  ${c.updated_at.slice(0, 16).replace('T', ' ')}  ${sanitize(c.title)}`).join('\n') || 'Nenhuma conversa neste projeto.' };
    case 'retomar': {
      const id = number(arg);
      const messages = memory.getMessages(id, project);
      if (!messages) throw new Error('Conversa não encontrada neste projeto.');
      agent.messages = messages;
      ctx.workspace.focus = null;
      session.conversationId = id;
      const last = messages.findLast((m) => m.role === 'assistant' && m.content);
      return { text: `Conversa ${id} retomada.${last ? `\n${dim(sanitize(last.content).slice(0, 400))}` : ''}` };
    }
    case 'buscar': return { text: memory.search(project, arg).map((r) => `[${r.source} ${r.id}] ${sanitize(r.excerpt)}`).join('\n') || 'Nada encontrado.' };
    case 'lembrar':
      if (!arg) throw new Error('Escreva o que devo lembrar.');
      return { text: `Memorizado com o número ${memory.addFact(project, arg)}.` };
    case 'memorias': return { text: memory.listFacts(project).map((f) => `${bold(f.id)}  [${f.kind}] ${sanitize(f.content)}`).join('\n') || 'Nenhuma memória.' };
    case 'esquecer': return { text: memory.deleteFact(number(arg), project) ? 'Memória apagada.' : 'Memória não encontrada.' };
    case 'apagar': {
      if (arg === 'tudo') return { confirmClear: true };
      const id = number(arg);
      const deleted = memory.deleteConversation(id, project);
      if (deleted && session.conversationId === id) { session.conversationId = null; agent.messages = []; }
      return { text: deleted ? 'Conversa apagada.' : 'Conversa não encontrada.' };
    }
    case 'acoes': return { text: app.audit.tail(20).map((a) => sanitize(`${a.time.slice(11, 19)} ${a.event} ${a.tool ?? ''} ${a.action ?? a.error ?? ''}${a.allowed === false ? ` → negado (${a.reason})` : ''}`)).join('\n') || 'Nenhuma ação registrada.' };
    default: throw new Error(`Comando desconhecido: /${name}. Veja /ajuda.`);
  }
}
