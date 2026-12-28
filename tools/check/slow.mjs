// Serves the finished build over a slow or shaky line, with the headers of vercel.json.
// node tools/check/slow.mjs [folder] [port] [settings]        e.g. dist 5224 rate=3&delay=200
//
// Settings, also while it runs through http://localhost:<port + 100>/set?...
//   rate   speed of the whole line, Mbit/s, 0 = unlimited
//   delay  time for a question and its answer, ms; the first connection of a visit takes three of them
//   loss   share of lost packets, 0..1; each holds up its answer for one delay
//   cut    every n-th request breaks off somewhere in its middle, 0 = never; first = requests counted before the visit
//   ranges 0 = the server knows no ranges and sends the whole file again
//   mode   up | down (connections are dropped) | mute (nobody answers)
// http://localhost:<port + 100>/log lists the requests since the last /reset.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { brotliCompressSync, constants } from 'node:zlib';

const ROOT = new URL('../..', import.meta.url).pathname.replace(/%20/g, ' ');
const [folder = join(ROOT, 'dist'), port = '5224', initial = ''] = process.argv.slice(2);

const PLAIN = { rate: 0, delay: 0, loss: 0, cut: 0, ranges: 1, mode: 'up' };
const line = { ...PLAIN };
const set = (query) => {
  for (const [k, v] of new URLSearchParams(query)) if (k in line) line[k] = k === 'mode' ? v : Number(v);
};
set(initial);

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.png': 'image/png', '.woff2': 'font/woff2', '.wasm': 'application/wasm', '.txt': 'text/plain', '.md': 'text/markdown',
};
const COMPRESSED = /^(text|application\/(javascript|json|wasm)|image\/svg)/;

/** Rules of vercel.json; the paths there mean the same as plain regular expressions. */
const config = join(ROOT, 'vercel.json');
const rules = existsSync(config) ? (JSON.parse(readFileSync(config, 'utf8')).headers ?? []).map((r) => ({ test: new RegExp(`^${r.source}$`), headers: r.headers })) : [];

const files = new Map();
function load(path) {
  const full = join(folder, normalize(path));
  if (!full.startsWith(folder) || !existsSync(full) || !statSync(full).isFile()) return null;
  const at = statSync(full).mtimeMs;
  const known = files.get(path);
  if (known?.at === at) return known;
  const type = TYPES[extname(full)] ?? 'application/octet-stream';
  let body = readFileSync(full);
  const etag = `"${createHash('md5').update(body).digest('hex')}"`;
  const plain = body;
  const packed = COMPRESSED.test(type);
  if (packed) body = brotliCompressSync(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } });
  const file = { at, type, body, plain, etag, packed };
  files.set(path, file);
  return file;
}

/* One pipe for all answers: packets take turns. */
const PACKET = 1460;
const active = new Set();
let last = performance.now();
let budget = 0;
setInterval(() => {
  const now = performance.now();
  const dt = now - last;
  last = now;
  if (line.mode === 'down') for (const s of active) s.res.destroy();
  if (!active.size || line.mode !== 'up') {
    budget = 0;
    return;
  }
  budget = line.rate > 0 ? Math.min(budget + (dt * line.rate * 1e6) / 8e3, (line.rate * 1e6) / 40) : 4e6;
  let moved = true;
  while (budget > 0 && moved) {
    moved = false;
    for (const s of active) {
      if (budget <= 0) break;
      if (s.wait > now || s.res.writableNeedDrain) continue;
      const n = Math.min(line.rate > 0 ? PACKET : 65536, s.body.length - s.at);
      if (line.loss > 0 && Math.random() < line.loss) s.wait = now + line.delay;
      s.res.write(s.body.subarray(s.at, s.at + n));
      s.at += n;
      s.entry.sent += n;
      budget -= n;
      moved = true;
      if (s.at >= s.end) {
        active.delete(s);
        // What was sent before the break still arrives.
        if (s.end < s.body.length) s.res.write('', () => setTimeout(() => s.res.destroy(), 20));
        else s.res.end();
      }
      // The next stream goes first next time.
      if (active.delete(s)) active.add(s);
    }
  }
}, 2);

let log = [];
let count = 0;
let fresh = true;
const server = createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const entry = { at: Math.round(performance.now()), path, status: 0, sent: 0, range: req.headers.range ?? '' };
  log.push(entry);
  if (line.mode === 'down') return req.socket.destroy();
  if (line.mode === 'mute') return;
  const wait = line.delay * (fresh ? 3 : 1);
  fresh = false;
  const cut = line.cut > 0 && ++count % line.cut === 0;
  setTimeout(() => {
    const file = load(path === '/' ? '/index.html' : path);
    if (!file) {
      entry.status = 404;
      res.writeHead(404, { 'content-type': 'text/plain' });
      return res.end('not found');
    }
    const head = { 'content-type': file.type, etag: file.etag, 'cache-control': 'public, max-age=0, must-revalidate' };
    for (const r of rules) if (r.test.test(path)) for (const h of r.headers) head[h.key.toLowerCase()] = h.value;
    if (req.headers['if-none-match'] === file.etag) {
      entry.status = 304;
      res.writeHead(304, head);
      return res.end();
    }
    const packed = file.packed && /\bbr\b/.test(req.headers['accept-encoding'] ?? '');
    let body = packed ? file.body : file.plain;
    if (packed) head['content-encoding'] = 'br';
    else if (line.ranges) head['accept-ranges'] = 'bytes';
    const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
    entry.status = 200;
    if (m && line.ranges && !packed) {
      const from = Number(m[1]);
      const to = m[2] ? Math.min(Number(m[2]), body.length - 1) : body.length - 1;
      if (from >= body.length) {
        entry.status = 416;
        res.writeHead(416, { 'content-range': `bytes */${body.length}` });
        return res.end();
      }
      entry.status = 206;
      head['content-range'] = `bytes ${from}-${to}/${body.length}`;
      body = body.subarray(from, to + 1);
    }
    // Compressed answers come in pieces without a length, as from the real server.
    if (!packed) head['content-length'] = body.length;
    res.writeHead(entry.status, head);
    res.flushHeaders();
    const s = { res, body, at: 0, end: cut ? Math.max(1, Math.floor(body.length * (0.2 + 0.6 * Math.random()))) : body.length, wait: 0, entry };
    if (cut) entry.cut = true;
    res.on('close', () => active.delete(s));
    active.add(s);
  }, wait);
});
server.keepAliveTimeout = 30000;
server.listen(Number(port));

createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/set') set(url.search);
  if (url.pathname === '/reset') {
    log = [];
    count = Number(url.searchParams.get('first') ?? 0);
    fresh = true;
    Object.assign(line, PLAIN);
    set(url.search);
  }
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(url.pathname === '/log' ? log : line));
}).listen(Number(port) + 100);
console.log(`${folder} on http://localhost:${port}`, JSON.stringify(line));
