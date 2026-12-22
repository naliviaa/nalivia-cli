const NOISE = new Set(['sizeof', 'char', 'const', 'void', 'int', 'NULL', 'stderr', 'stdout', 'strlen', 'if', 'return', 'fprintf', 'printf', 'sprintf', 'strcpy', 'strcat', 'popen', 'system', 'syslog', 'fp']);
const INPUT = /getenv\s*\(|\bargv\b|\boptarg\b|\b(?:fgets|getline|recv|recvfrom|read|fread|scanf|gets)\s*\(|req\.(?:body|query|params)|request\.(?:GET|POST|args|form)|\$_(?:GET|POST|REQUEST|COOKIE)|\binput\s*\(|sys\.argv|location\.(?:hash|search)/;

/**
 * Procura evidências nas linhas anteriores: o valor é fixo? O tamanho foi conferido?
 * O dado vem de fora? É uma análise simples, dentro do arquivo, não uma prova.
 */
export function assess(lines, index, title) {
  const line = lines[index];
  if (/chave privada|senha ou token|certificado/.test(title)) return { shift: 0, label: 'verificar', why: 'conferir se o valor é real ou só exemplo' };
  // Só o último argumento interessa nas cópias: é a origem do dado.
  const call = /str(?:cpy|cat)/.test(title) ? line.slice(line.lastIndexOf(',') + 1) : line.slice(line.search(/\(/) + 1);
  const names = [...new Set((call.replace(/"(?:[^"\\]|\\.)*"/g, '').match(/[A-Za-z_]\w*/g) ?? []).filter((n) => !NOISE.has(n)))].slice(0, 6);
  if (/sanitiz|escapeHtml|DOMPurify|shellescape|shlex\.quote/i.test(line)) return { shift: -2, label: 'provável falso alarme', why: 'o valor passa por uma função de limpeza' };
  const from = Math.max(0, index - 60);
  const before = lines.slice(from, index);
  for (const name of names) {
    const fixed = new RegExp(`(?:#\\s*define\\s+${name}\\s+"|\\b(?:const|static)\\b[^;=()]*\\b${name}\\s*(?:\\[\\w*\\])?\\s*=\\s*"|\\bconst\\s+${name}\\s*=\\s*['"\\d])`);
    if (lines.some((l) => fixed.test(l))) return { shift: -2, label: 'provável falso alarme', why: `"${name}" é um valor fixo do programa` };
  }
  let source = null;
  let checked = null;
  for (const [i, text] of before.entries()) {
    const name = names.find((n) => new RegExp(`\\b${n}\\b`).test(text));
    if (!name) continue;
    const at = from + i + 1;
    if (INPUT.test(text) && !source) source = { shift: 1, label: 'suspeita forte', why: `"${name}" recebe dado de fora na linha ${at}` };
    // Vale a conferência feita na mesma linha ou depois de o dado chegar.
    if (/strlen\s*\(|sizeof|MAXPATHLEN|PATH_MAX/.test(text) && /malloc|alloc|if\s*\(|>=?|<=?/.test(text)) checked = { shift: -1.5, label: 'provável falso alarme', why: `há conferência de tamanho de "${name}" na linha ${at}` };
  }
  if (checked) return checked;
  if (source) return source;
  if (INPUT.test(line)) return { shift: 1, label: 'suspeita forte', why: 'usa dado de fora na mesma linha' };
  return { shift: 0, label: 'verificar', why: 'a origem do dado não aparece nas linhas próximas' };
}

/** Em qual critério de falha do FreeBSD o achado cairia, se fosse confirmado. */
export function criterionFor(title) {
  if (/shell|eval|SQL|XSS|inclus|sistema/i.test(title)) return 'injeção de código';
  if (/chave|senha|certificado/i.test(title)) return 'vazamento de memória ou dados';
  if (/tempor|corrida/i.test(title)) return 'escalada de privilégio';
  return 'escalada de privilégio ou negação de serviço';
}
