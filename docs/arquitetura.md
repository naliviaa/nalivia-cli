# Arquitetura

```text
cli ──► agent ──► llm (Ollama)
          │
          ▼
        tools ──► permissions ──► arquivos | comandos | web | memória
          │
          ▼
       logging
```

| Pasta | Responsabilidade |
|---|---|
| `src/cli` | Opções, conversa, comandos `/`, exibição e fluxo `/testes` |
| `src/agent` | Ciclo do agente, instruções e limite de contexto |
| `src/llm` | Comunicação com o Ollama |
| `src/tools` | Ferramentas e registro (validação → permissão → execução) |
| `src/permissions` | Acesso a pastas, risco dos comandos e autorização |
| `src/web` | Pesquisa, leitura de páginas e fontes |
| `src/memory` | SQLite com busca textual e migrações |
| `src/logging` | Registro de ações, com segredos ocultos |

## Decisões

- **O modelo não decide permissões.** Ele pede; o código classifica e a usuária autoriza.
- **Comandos sem shell.** Programa e argumentos vão separados, então `;`, `|` e `&&` não funcionam.
- **Fora do projeto, tudo pergunta.** A autorização de leitura pode valer para uma pasta durante a sessão; a de gravação é sempre individual.
- **Fontes vêm do código.** A lista mostra URLs realmente consultadas, não o que o modelo escreveu.
- **Links desconhecidos pedem autorização,** porque uma URL inventada poderia carregar dados do projeto.
- **`/testes` é guiado pelo código.** O resultado final é o código de saída, não a opinião do modelo.

## Nova ferramenta

Crie um objeto com `name`, `description`, `schema` (Zod) e `prepare(args, ctx)`. O `prepare` devolve `level` (`read`, `ask`, `danger` ou `block`), `summary` e `run`. Depois inclua-o em `src/tools/registry.js`.
