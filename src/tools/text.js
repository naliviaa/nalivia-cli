import fs from 'node:fs';

const MAX_PIECE = 1_000_000;

function assertFile(file) {
  if (!fs.statSync(file).isFile()) throw new Error('Não é um arquivo.');
}

/**
 * Lê um arquivo de qualquer tamanho, linha a linha, sem carregá-lo inteiro.
 * Linhas gigantes saem em pedaços com o mesmo número.
 */
export async function* readLines(file, signal) {
  assertFile(file);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let buffer = '';
  let number = 1;
  for await (const chunk of fs.createReadStream(file, { signal, highWaterMark: 256 * 1024 })) {
    if (chunk.includes(0)) throw new Error('Arquivo binário.');
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      yield { number, text: line.endsWith('\r') ? line.slice(0, -1) : line };
      number += 1;
    }
    if (buffer.length > MAX_PIECE) {
      yield { number, text: buffer };
      buffer = '';
    }
  }
  buffer += decoder.decode();
  if (buffer) yield { number, text: buffer };
}

/** Texto completo, necessário para editar. O único teto é o de uma string do Node (~512 MB). */
export function readText(file) {
  assertFile(file);
  const buffer = fs.readFileSync(file);
  if (buffer.includes(0)) throw new Error('Arquivo binário.');
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer);
}
