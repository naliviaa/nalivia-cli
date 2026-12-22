# nalivia

IA de terminal pessoal: conversa, lê e edita projetos, executa comandos e pesquisa na internet.
O raciocínio roda no seu computador com o [Ollama](https://ollama.com), sem cobrança por tokens.

## Instalação

Requisitos: Node.js 24 ou mais novo (recomendado: 26), Ollama e 8 GB de RAM (16 GB recomendados).

```bash
git clone https://github.com/naliviaa/nalivia-cli.git
cd nalivia-cli
npm ci
npm link
ollama pull granite4:tiny-h
```

## Uso

```bash
nalivia                                   # conversa na pasta atual
nalivia -p "explique o package.json"      # uma pergunta, sem alterar nada
npm test 2>&1 | nalivia -p "o que falhou?"
nalivia --chat                            # sem ferramentas, mais rápido
```

Dentro da conversa, `/ajuda` lista os comandos. Os principais: `/testes`, `/desfazer`, `/historico`, `/memorias` e `/modelo`.

### Arquivos que ela lê

Texto e código de qualquer tamanho, PDF, Word (`.docx`), Excel (`.xlsx`), PowerPoint (`.pptx`), LibreOffice, imagens PNG, JPEG e WebP, e a lista de itens de arquivos `.zip`. De outros binários, mostra os bytes iniciais e os textos encontrados. Para imagens, baixe antes o modelo de visão: `ollama pull qwen3.5:4b`. A edição continua restrita a arquivos de texto.

### Especialistas e auditoria de código

Ela reconhece o tipo de pedido (segurança, testes, programação, documentos ou pesquisa), segue um método próprio e tenta outro caminho quando algo falha. As autorizações continuam valendo.

`/auditar <pasta, arquivo ou .zip>`, ou um pedido como "procure brechas nesse código", procura padrões perigosos em C, JavaScript, Python, PHP e Java. O resultado são **suspeitas para revisar**, não falhas confirmadas, e não achar nada não prova que o código é seguro.

Quando o código é o do FreeBSD, ela também baixa os 30 avisos de segurança mais recentes do site oficial e compara cada patch com os seus arquivos: correção presente, ausente ou inconclusiva. O critério do que é falha vem da própria página de segurança do FreeBSD.

### Leitura de sites

Peça, por exemplo, "leia o site do FreeBSD na aba de suporte". Ela abre o site, procura a seção e lê. Projetos conhecidos podem ser citados pelo nome; para os outros, informe o endereço.

## Segurança

- Leitura livre apenas na pasta aberta e nas listadas em `extraDirs`. No resto do computador, ler, criar e alterar arquivos pede autorização.
- Arquivos sensíveis (senhas, chaves) e de sistema exigem digitar "sim". A configuração, a memória e os registros da própria nalivia não podem ser alterados por ela.
- Toda gravação mostra o diff e pede autorização. Todo comando pede autorização.
- Comandos perigosos exigem digitar "sim"; alguns, como `sudo`, são sempre bloqueados.
- Páginas da internet não alcançam a sua rede local.
- As ações ficam registradas em `acoes.jsonl`.

**Limite:** um comando autorizado roda com as suas permissões de usuário e pode acessar qualquer coisa que você acessa. A nalivia não isola comandos em um contêiner. Leia antes de autorizar.

## Privacidade

Conversas, memórias e registros ficam fora do projeto, em `~/.local/share/nalivia` (Linux) ou `%LOCALAPPDATA%\nalivia` (Windows). Ao pesquisar, os termos da busca são enviados aos sites consultados.

## Configuração

Arquivo opcional `~/.config/nalivia/config.json` (Linux) ou `%APPDATA%\nalivia\config.json` (Windows):

| Campo | Padrão | Para que serve |
|---|---|---|
| `model` | `granite4:tiny-h` | Modelo do Ollama |
| `visionModel` | `qwen3.5:4b` | Modelo que descreve imagens |
| `contextTokens` | `8192` | Memória de curto prazo; mais alto usa mais RAM |
| `maxSteps` | `15` | Limite de passos do agente por pedido |
| `commandTimeoutSeconds` | `180` | Tempo máximo de um comando |
| `think` | `false` | Raciocínio longo, mais lento |
| `extraDirs` | `[]` | Outras pastas com leitura livre |
| `searxngUrl` | `null` | Endereço de um [SearXNG](https://docs.searxng.org) seu, para busca geral |

Sem SearXNG, a pesquisa usa documentações oficiais, Stack Overflow, GitHub, MDN, npm e Wikipédia, todos gratuitos e com limite de uso por hora ou por dia.

## Desenvolvimento

`npm test` roda os testes sem precisar do Ollama. A arquitetura está em [docs/arquitetura.md](docs/arquitetura.md).
