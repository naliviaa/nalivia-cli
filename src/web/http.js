import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { pipeline } from 'node:stream';
import zlib from 'node:zlib';

const blocked = new net.BlockList();
for (const [address, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]]) {
  blocked.addSubnet(address, prefix, 'ipv4');
}
const publicV6 = new net.BlockList();
publicV6.addSubnet('2000::', 3, 'ipv6');
const tunnelV6 = new net.BlockList();
tunnelV6.addSubnet('2002::', 16, 'ipv6');
tunnelV6.addSubnet('2001::', 32, 'ipv6');

export function isPublicAddress(ip) {
  if (net.isIPv4(ip)) return !blocked.check(ip, 'ipv4');
  return net.isIPv6(ip) && publicV6.check(ip, 'ipv6') && !tunnelV6.check(ip, 'ipv6');
}

/** DNS que recusa endereços internos: impede uma página de alcançar sua rede local. */
function publicLookup(hostname, options, callback) {
  dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error);
    if (!addresses.length || addresses.some((a) => !isPublicAddress(a.address))) {
      return callback(new Error(`Endereço interno bloqueado: ${hostname}`));
    }
    return options.all ? callback(null, addresses) : callback(null, addresses[0].address, addresses[0].family);
  });
}

export function assertPublicUrl(input) {
  const url = new URL(input);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Só aceito endereços http e https.');
  if (url.username || url.password) throw new Error('Endereço com usuário e senha não é aceito.');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) && !isPublicAddress(host)) throw new Error('Endereço interno bloqueado.');
  return url;
}

function requestOnce(url, { signal, headers }) {
  return new Promise((resolve, reject) => {
    const client = url.protocol === 'https:' ? https : http;
    client.get(url, {
      lookup: publicLookup,
      signal,
      headers: { 'user-agent': 'nalivia-cli/0.1', accept: 'text/html,application/json,text/plain;q=0.9', 'accept-encoding': 'gzip, br', ...headers },
    }, resolve).on('error', reject);
  });
}

function readBody(response, maxBytes) {
  const encoding = response.headers['content-encoding'];
  const decoder = encoding === 'gzip' ? zlib.createGunzip() : encoding === 'br' ? zlib.createBrotliDecompress() : null;
  const stream = decoder ? pipeline(response, decoder, () => {}) : response;
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    stream.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        response.destroy();
        stream.destroy();
        reject(new Error('Página grande demais.'));
      } else chunks.push(chunk);
    });
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.on('error', reject);
    response.on('aborted', () => reject(new Error('Conexão interrompida.')));
  });
}

/** GET com limite de tempo e tamanho; valida cada redirecionamento. */
export async function httpGet(input, { signal, headers = {}, maxBytes = 4_000_000, allowRedirect = () => true } = {}) {
  const timeout = AbortSignal.timeout(20_000);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let url = assertPublicUrl(input);
  for (let hop = 0; hop < 6; hop += 1) {
    const response = await requestOnce(url, { signal: combined, headers });
    if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
      response.destroy();
      const next = assertPublicUrl(new URL(response.headers.location, url));
      if (!allowRedirect(url, next)) throw new Error(`A página redireciona para outro site: ${next.href}`);
      url = next;
      continue;
    }
    if (response.statusCode !== 200) {
      response.destroy();
      throw new Error(`O site respondeu HTTP ${response.statusCode}`);
    }
    const body = await readBody(response, maxBytes);
    const type = response.headers['content-type'] ?? '';
    const charset = /charset=["']?([\w-]+)/i.exec(type)?.[1] ?? 'utf-8';
    let decoder;
    try { decoder = new TextDecoder(charset); } catch { decoder = new TextDecoder(); }
    return { url: url.href, type, text: decoder.decode(body) };
  }
  throw new Error('Redirecionamentos demais.');
}
