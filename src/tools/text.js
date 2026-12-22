import fs from 'node:fs';
import { convertedLines, detectFormat } from './formats.js';

const MAX_PIECE = 1_000_000;

function assertFile(file) {
  if (!fs.statSync(file).isFile()) throw new Error('Não é um arquivo.');
}

/**
 * Lê um arquivo de qualquer tamanho, linha a linha, sem carregá-lo inteiro.
 * Linhas gigantes saem em pedaços com o mesmo número.
 */
export async function* readLines(file, signal, encoding = 'utf-8') {
  assertFile(file);
  const decoder = new TextDecoder(encoding, { fatal: true });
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

/** Lê qualquer arquivo como linhas: texto direto, texto antigo (Windows-1252) ou binário convertido. */
export async function* readAnyLines(file, options) {
  const format = detectFormat(file);
  if (format !== 'text') { yield* convertedLines(file, format, options); return; }
  let last = 0;
  let encoding = 'utf-8';
  for (;;) {
    try {
      for await (const line of readLines(file, options.signal, encoding)) {
        // Depois de trocar a codificação, não repete o que já saiu.
        if (line.number <= last) continue;
        yield line;
        last = line.number;
      }
      return;
    } catch (error) {
      if (error.code !== 'ERR_ENCODING_INVALID_ENCODED_DATA' || encoding !== 'utf-8') throw error;
      encoding = 'windows-1252';
    }
  }
}

/** Texto completo, necessário para editar. O único teto é o de uma string do Node (~512 MB). */
export function readText(file) {
  assertFile(file);
  const buffer = fs.readFileSync(file);
  if (buffer.includes(0)) throw new Error('Arquivo binário.');
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer);
}
