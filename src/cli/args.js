import { parseArgs } from 'node:util';

export const HELP = `nalivia: sua IA de terminal, local e privada

Uso:
  nalivia                       abre a conversa na pasta atual
  nalivia -p "pergunta"         responde uma vez e sai (nunca altera nada)
  comando | nalivia -p "..."    inclui a saída do comando na pergunta

Opções:
  -p, --prompt <texto>   pergunta única
  -m, --model <nome>     usa outro modelo do Ollama só desta vez
  -d, --dir <pasta>      pasta do projeto (padrão: pasta atual)
      --chat             só conversa, sem ferramentas (mais rápido)
  -v, --version          mostra a versão
  -h, --help             mostra esta ajuda`;

/** Lança erro (com mensagem clara) quando uma opção é desconhecida. */
export function parseCliArgs(argv) {
  const { values } = parseArgs({
    args: argv,
    strict: true,
    allowPositionals: false,
    options: {
      prompt: { type: 'string', short: 'p' },
      model: { type: 'string', short: 'm' },
      dir: { type: 'string', short: 'd' },
      chat: { type: 'boolean', default: false },
      version: { type: 'boolean', short: 'v', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  return values;
}
