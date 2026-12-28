import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { gzipSync } from 'node:zlib';
import type { Plugin } from 'vite';
import { packMesh } from '../../src/core/mesh-pack.ts';

/** Files of public/ that get a hash into their name, so that browsers may keep them for good. */
const HASHED = /^(resorts\/[^/]+\/.+\.(bin|json|webp)|(models|textures|fonts)\/.+\.(bin|webp|jpg|png|woff2)|title\.webp)$/;

const hashed = (path: string, hash: string) => path.replace(/\.(\w+)$/, `.${hash}.$1`);

/**
 * Knows the files the game fetches: hands their hashes and lengths to the program, packs what is packed only for the
 * transfer, and writes a page that needs as few answers as possible before something is seen.
 */
export function site(root: string, hosted = false): Plugin {
  const pub = join(root, 'public');
  const list: Record<string, [string, number]> = {};
  const packed = new Map<string, Uint8Array>();
  let build = false;
  let out = '';

  const read = (path: string): Uint8Array => {
    const raw = readFileSync(join(pub, path));
    return build && path === 'models/skier.bin' ? gzipSync(packMesh(raw), { level: 9 }) : raw;
  };
  const collect = () => {
    for (const e of readdirSync(pub, { recursive: true, withFileTypes: true })) {
      const path = relative(pub, join(e.parentPath, e.name));
      if (!e.isFile() || !HASHED.test(path)) continue;
      const body = read(path);
      list[path] = [build ? createHash('sha256').update(body).digest('hex').slice(0, 8) : '', body.length];
      if (build && path === 'models/skier.bin') packed.set(path, body);
    }
  };
  const resorts = () => {
    const ids = JSON.parse(readFileSync(join(pub, 'resorts/index.json'), 'utf8')) as string[];
    return ids.map((id) => {
      const { name, country, attribution } = JSON.parse(readFileSync(join(pub, `resorts/${id}/meta.json`), 'utf8'));
      return { id, name, country, attribution };
    });
  };
  /** Addresses in the style sheet and the page. */
  const address = (text: string) => text.replace(/\/((?:title|fonts\/[\w-]+)\.(?:webp|woff2))/g, (all, path: string) => (list[path] ? `/${hashed(path, list[path][0])}` : all));

  return {
    name: 'site',
    enforce: 'post',
    config(_, { command }) {
      build = command === 'build';
      collect();
      return { define: { __FILES__: JSON.stringify(list), __RESORTS__: JSON.stringify(resorts()) } };
    },
    configResolved(c) {
      out = join(c.root, c.build.outDir);
    },
    generateBundle: {
      order: 'post',
      handler(_, bundle) {
        const page = bundle['index.html'];
        if (page?.type !== 'asset') return;
        let html = String(page.source);
        const js = Object.values(bundle).find((f) => f.type === 'chunk' && f.isEntry);
        if (js?.type !== 'chunk') return;
        // One answer less to wait for, and nothing that can go missing: the style sheet is part of the page.
        for (const f of Object.values(bundle)) {
          if (f.type !== 'asset' || !f.fileName.endsWith('.css') || !html.includes(f.fileName)) continue;
          const css = String(f.source);
          html = html.replace(new RegExp(`\\s*<link rel="stylesheet"[^>]*${f.fileName}"[^>]*>`), () => `\n    <style>${css.trim()}</style>`);
          delete bundle[f.fileName];
        }
        const script = (name: string) => readFileSync(join(root, 'tools/build', name), 'utf8').replace(/^\s*\/\/.*\n/gm, '');
        const start = script('start.js')
          .replace('__PROGRAM__', `/${js.fileName}`)
          .replace('__SIZE__', String(Buffer.byteLength(js.code)));
        html = html
          .replace(new RegExp(`\\s*<script type="module"[^>]*${js.fileName}"[^>]*></script>`), '')
          .replace('<meta charset="utf-8" />', (m) => `${m}\n    <script>\n${script('guard.js')}</script>`)
          .replace('<!--start-->', () => `<script>\n${start}</script>`)
          .replace(
            '</title>',
            `</title>\n    <link rel="preload" as="image" href="/title.webp" fetchpriority="high" />\n    <link rel="preload" as="font" type="font/woff2" href="/fonts/zjazd-sans.woff2" crossorigin />`,
          );
        // Counts visits; the game does not wait for it.
        if (hosted) html = html.replace('</head>', '  <script async src="/_vercel/insights/script.js"></script>\n  </head>');
        page.source = address(html);
      },
    },
    closeBundle() {
      if (!build || !existsSync(out)) return;
      for (const [path, [hash]] of Object.entries(list)) {
        const from = join(out, path);
        if (!existsSync(from)) continue;
        writeFileSync(join(out, hashed(path, hash)), packed.get(path) ?? readFileSync(from));
        rmSync(from);
      }
    },
  };
}
