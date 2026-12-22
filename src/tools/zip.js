import fs from 'node:fs';
import zlib from 'node:zlib';

const MAX_ENTRY = 50_000_000;

/** Lê itens de um .zip direto do arquivo, sem extrair nada para o disco nem carregá-lo inteiro. */
export class ZipReader {
  constructor(file) {
    this.fd = fs.openSync(file, 'r');
    try {
      this.entries = this.#readDirectory(fs.fstatSync(this.fd).size);
    } catch (error) {
      this.close();
      throw error;
    }
  }

  #bytes(position, length) {
    const buffer = Buffer.alloc(length);
    if (fs.readSync(this.fd, buffer, 0, length, position) !== length) throw new Error('Arquivo zip incompleto.');
    return buffer;
  }

  #readDirectory(size) {
    const tailStart = Math.max(0, size - 65_557);
    const tail = this.#bytes(tailStart, size - tailStart);
    const end = tail.lastIndexOf(Buffer.from('PK\u0005\u0006', 'latin1'));
    if (end < 0) throw new Error('Arquivo zip inválido ou incompleto.');
    let length = tail.readUInt32LE(end + 12);
    let offset = tail.readUInt32LE(end + 16);
    if (end >= 20 && tail.readUInt32LE(end - 20) === 0x07064b50) {
      const zip64 = this.#bytes(Number(tail.readBigUInt64LE(end - 12)), 56);
      length = Number(zip64.readBigUInt64LE(40));
      offset = Number(zip64.readBigUInt64LE(48));
    }
    if (offset + length > size) throw new Error('Arquivo zip inválido.');
    const dir = this.#bytes(offset, length);
    const entries = new Map();
    for (let p = 0; p + 46 <= dir.length && dir.readUInt32LE(p) === 0x02014b50;) {
      const [nameLength, extraLength, commentLength] = [dir.readUInt16LE(p + 28), dir.readUInt16LE(p + 30), dir.readUInt16LE(p + 32)];
      const name = dir.toString('utf8', p + 46, p + 46 + nameLength);
      const entry = { name, encrypted: Boolean(dir.readUInt16LE(p + 8) & 1), method: dir.readUInt16LE(p + 10), packed: dir.readUInt32LE(p + 20), size: dir.readUInt32LE(p + 24), offset: dir.readUInt32LE(p + 42) };
      const extraEnd = p + 46 + nameLength + extraLength;
      for (let x = p + 46 + nameLength; x + 4 <= extraEnd; x += 4 + dir.readUInt16LE(x + 2)) {
        if (dir.readUInt16LE(x) !== 1) continue;
        let at = x + 4;
        for (const field of ['size', 'packed', 'offset']) if (entry[field] === 0xffffffff) { entry[field] = Number(dir.readBigUInt64LE(at)); at += 8; }
      }
      entries.set(name, entry);
      p = extraEnd + commentLength;
    }
    return entries;
  }

  read(name) {
    const entry = this.entries.get(name);
    if (!entry) throw new Error(`"${name}" não existe dentro do zip.`);
    if (entry.encrypted) throw new Error('Este item do zip tem senha.');
    if (entry.size > MAX_ENTRY || entry.packed > MAX_ENTRY) throw new Error('Item do zip maior que 50 MB.');
    const header = this.#bytes(entry.offset, 30);
    const data = this.#bytes(entry.offset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28), entry.packed);
    if (entry.method === 0) return data;
    if (entry.method === 8) return entry.packed ? zlib.inflateRawSync(data, { maxOutputLength: MAX_ENTRY }) : data;
    throw new Error('Compressão do zip não suportada.');
  }

  close() { fs.closeSync(this.fd); }
}

export function withZip(file, work) {
  const zip = new ZipReader(file);
  const finish = () => zip.close();
  let result;
  try { result = work(zip); } catch (error) { finish(); throw error; }
  if (typeof result?.then === 'function') return result.finally(finish);
  finish();
  return result;
}

/** Nome exato ou, se for único, o item que termina com o caminho pedido. */
export function findEntry(zip, inner) {
  const wanted = inner.replace(/\\/g, '/').replace(/^\.?\/+|\/+$/g, '');
  if (!wanted || zip.entries.has(wanted)) return wanted;
  const matches = new Set();
  for (const name of zip.entries.keys()) {
    if (name.startsWith(`${wanted}/`)) return wanted;
    // Pastas nem sempre têm um item próprio no zip: vale o trecho do caminho.
    const at = `${name}/`.indexOf(`/${wanted}/`);
    if (at >= 0) matches.add(name.slice(0, at + 1 + wanted.length));
  }
  if (matches.size === 1) return [...matches][0];
  throw new Error(`"${wanted}" não está dentro do zip.${matches.size ? ` Você quis dizer: ${[...matches].slice(0, 5).join(', ')}?` : ' Use list_files no zip para ver os itens.'}`);
}
