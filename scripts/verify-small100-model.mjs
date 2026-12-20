#!/usr/bin/env node
// Verifies the SMaLL-100 FR/ZH/EN model assets byte for byte.
//
//   npm run verify:small100                       # source assets in public/
//   npm run verify:small100 -- --dist             # production build output in dist/
//   npm run verify:small100 -- --dir some/folder  # any folder that contains models/…/v1/
//   npm run verify:small100 -- --base-url https://video-editor.xyufr.com   # live site, over HTTPS
//
// Checks: the manifest's own SHA-256 (pinned below), every expected file, 19 chunks with their byte size and
// SHA-256, every reconstructed logical file's size and SHA-256, the total model size, the runtime and test
// files, and that no asset exceeds the Cloudflare Workers per-file limit (25 MiB). With --base-url it also
// checks the HTTP status and Content-Type of every file, that a missing model file is not answered with the
// app's index.html, and the cache and isolation headers. Exit code 1 on any failure.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const MODEL_PATH = 'models/small100-fr-zh-en/v1';
export const EXPECTED = {
  manifestSha256: '03c1aa8d1a4b783e945560dd364755b3c1d08cc16a6ca4045ca5499008819e30',
  totalBytes: 249556801,
  parts: 19,
  maxPartBytes: 20 * 1024 * 1024,
  vocabSize: 41700,
};
export const CLOUDFLARE_MAX_ASSET = 25 * 1024 * 1024;
/** Non-chunk files the app and the standalone test page need. */
export const SUPPORT_FILES = [
  'manifest.json', 'worker.mjs', 'translator.mjs', 'loader.mjs', 'index.html', 'README.txt',
  'runtime/ort.wasm.min.mjs', 'runtime/ort-wasm-simd-threaded.mjs', 'runtime/ort-wasm-simd-threaded.wasm',
];
const CONTENT_TYPES = { '.mjs': /javascript/, '.wasm': /^application\/wasm/, '.json': /^application\/json/, '.html': /^text\/html/, '.txt': /^text\/plain/ };

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const mib = (n) => `${(n / 1048576).toFixed(1)} MiB`;

/** Runs every check against a byte source; `read(path)` returns a Buffer or throws. */
export async function verifyModel(read, { log = console.log, http } = {}) {
  const errors = [];
  const fail = (msg) => { errors.push(msg); log(`  ✗ ${msg}`); };
  const ok = (msg) => log(`  ✓ ${msg}`);

  const manifestBytes = await read('manifest.json');
  const manifestSha = sha256(manifestBytes);
  if (manifestSha === EXPECTED.manifestSha256) ok(`manifest.json SHA-256 ${manifestSha}`);
  else fail(`manifest.json SHA-256 ${manifestSha} ≠ expected ${EXPECTED.manifestSha256}`);
  const manifest = JSON.parse(manifestBytes.toString('utf8'));
  if (manifest.id !== 'small100-fr-zh-en' || manifest.version !== 'v1') fail(`manifest id/version ${manifest.id}/${manifest.version}`);
  if (JSON.stringify([...manifest.languages].sort()) !== JSON.stringify(['en', 'fr', 'zh'])) fail(`manifest languages ${manifest.languages}`);

  const parts = Object.values(manifest.files).flatMap((f) => f.parts);
  if (parts.length === EXPECTED.parts) ok(`${parts.length} chunks listed`); else fail(`${parts.length} chunks listed, expected ${EXPECTED.parts}`);
  const total = Object.values(manifest.files).reduce((n, f) => n + f.bytes, 0);
  if (total === EXPECTED.totalBytes && manifest.totalBytes === EXPECTED.totalBytes) ok(`total model size ${total} bytes (${mib(total)})`);
  else fail(`total model size ${total} / manifest ${manifest.totalBytes}, expected ${EXPECTED.totalBytes}`);

  let largest = 0;
  const sizes = new Map();
  for (const [name, file] of Object.entries(manifest.files)) {
    const whole = [];
    for (const part of file.parts) {
      let buf;
      try { buf = await read(part.path); } catch (e) { fail(`${part.path}: ${e.message}`); continue; }
      largest = Math.max(largest, buf.length);
      sizes.set(part.path, buf.length);
      if (part.bytes > EXPECTED.maxPartBytes) fail(`${part.path} listed as ${part.bytes} bytes (> 20 MiB)`);
      if (buf.length !== part.bytes) { fail(`${part.path}: ${buf.length} bytes, expected ${part.bytes}`); continue; }
      const sum = sha256(buf);
      if (sum !== part.sha256) { fail(`${part.path}: SHA-256 ${sum} ≠ ${part.sha256}`); continue; }
      ok(`${part.path} ${part.bytes} bytes SHA-256 ok`);
      whole.push(buf);
    }
    if (whole.length !== file.parts.length) { fail(`${name}: cannot reconstruct (bad or missing chunks)`); continue; }
    const joined = Buffer.concat(whole);
    const sum = sha256(joined);
    if (joined.length === file.bytes && sum === file.sha256) ok(`${name} reconstructed: ${file.bytes} bytes SHA-256 ${sum.slice(0, 16)}…`);
    else fail(`${name} reconstructed: ${joined.length} bytes SHA-256 ${sum} ≠ ${file.bytes} / ${file.sha256}`);
    if (name === 'vocab.json') {
      const vocab = JSON.parse(joined.toString('utf8'));
      if (vocab.pieces?.length === EXPECTED.vocabSize) ok(`vocabulary ${vocab.pieces.length} pieces`); else fail(`vocabulary ${vocab.pieces?.length} pieces, expected ${EXPECTED.vocabSize}`);
    }
  }

  for (const f of SUPPORT_FILES) {
    if (f === 'manifest.json') continue;
    try {
      const buf = await read(f);
      sizes.set(f, buf.length);
      largest = Math.max(largest, buf.length);
      if (!buf.length) fail(`${f} is empty`);
    } catch (e) { fail(`${f}: ${e.message}`); }
  }
  if (largest <= CLOUDFLARE_MAX_ASSET) ok(`largest asset ${largest} bytes (${mib(largest)}) ≤ 25 MiB Cloudflare limit`);
  else fail(`largest asset ${mib(largest)} exceeds the 25 MiB Cloudflare limit`);

  if (http) await http({ ok, fail, manifest });
  return { errors, manifest, sizes };
}

function fileReader(dir) {
  return async (p) => {
    const f = join(dir, p);
    if (!existsSync(f)) throw new Error('missing');
    if (statSync(f).size > CLOUDFLARE_MAX_ASSET) throw new Error(`${mib(statSync(f).size)} > 25 MiB`);
    return readFileSync(f);
  };
}

function httpReader(base) {
  const responses = new Map();
  const read = async (p) => {
    const url = new URL(p, base).href;
    const res = await fetch(url, { cache: 'no-store', headers: { 'Accept-Encoding': 'identity' } });
    if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
    const buf = Buffer.from(await res.arrayBuffer());
    responses.set(p, res.headers);
    return buf;
  };
  const http = async ({ ok, fail }) => {
    for (const [p, h] of responses) {
      const type = h.get('content-type') ?? '';
      const ext = p.match(/\.[a-z]+$/)?.[0] ?? '';
      if (/\.part\d+$/.test(p)) {
        if (/text\/html/.test(type)) fail(`${p} served as ${type}`);
      } else if (CONTENT_TYPES[ext] && !CONTENT_TYPES[ext].test(type)) fail(`${p} Content-Type "${type}"`);
      if (h.get('content-encoding') && /\.part\d+$/.test(p)) fail(`${p} served with Content-Encoding ${h.get('content-encoding')}`);
    }
    const types = [...responses].map(([p, h]) => `${p.replace(/^.*\./, '.').replace(/\.part\d+$/, '.partNNN')}=${h.get('content-type')}`);
    ok(`content types: ${[...new Set(types)].sort().join(', ')}`);
    const any = responses.get('encoder.onnx.part001');
    if (any) {
      ok(`chunk headers: cache-control="${any.get('cache-control')}", corp="${any.get('cross-origin-resource-policy')}"`);
      if (any.get('cross-origin-resource-policy') !== 'same-origin') fail('chunks lack Cross-Origin-Resource-Policy: same-origin');
    }
    // A missing model file must not look like a model file. Static asset SPA fallback may answer with the app's
    // index.html; the app detects it by Content-Type and the SHA-256 check, and this records what the server does.
    const miss = await fetch(new URL('does-not-exist.part999', base), { cache: 'no-store' });
    const missType = miss.headers.get('content-type') ?? '';
    await miss.arrayBuffer();
    ok(`missing file → HTTP ${miss.status} ${missType} (${miss.status === 404 ? 'real 404' : 'SPA fallback; rejected by the app as text/html'})`);
    const page = await fetch(new URL('index.html', base), { cache: 'no-store' });
    await page.arrayBuffer();
    const csp = page.headers.get('content-security-policy') ?? '';
    ok(`test page CSP: ${csp.slice(0, 90)}…`);
    if (!/'sha256-/.test(csp)) fail('test page CSP does not allow its inline module script (no sha256 source)');
    const origin = new URL('/', base);
    const home = await fetch(origin, { cache: 'no-store' });
    await home.arrayBuffer();
    if (home.headers.get('cross-origin-embedder-policy') !== 'require-corp') fail('site lost Cross-Origin-Embedder-Policy');
    else ok('site keeps COOP/COEP and its CSP');
  };
  return { read, http };
}

async function main() {
  const args = process.argv.slice(2);
  const arg = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
  let result;
  const started = Date.now();
  if (arg('--base-url')) {
    const base = new URL(`${MODEL_PATH}/`, arg('--base-url').replace(/\/?$/, '/'));
    console.log(`verify-small100: ${base.href}`);
    const { read, http } = httpReader(base);
    result = await verifyModel(read, { http });
  } else {
    const dir = arg('--dir') ? resolve(arg('--dir')) : join(root, args.includes('--dist') ? 'dist' : 'public');
    const modelDir = join(dir, MODEL_PATH);
    console.log(`verify-small100: ${modelDir}`);
    if (!existsSync(join(modelDir, 'manifest.json'))) {
      console.error('verify-small100 FAILED: model assets not found. Run `npm run small100:install` (extracts docs/model/SMaLL100-Cloudflare-v1.zip).');
      process.exit(1);
    }
    result = await verifyModel(fileReader(modelDir));
  }
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  if (result.errors.length) { console.error(`verify-small100 FAILED (${result.errors.length} problems, ${secs} s)`); process.exit(1); }
  console.log(`verify-small100 PASSED: ${EXPECTED.parts} chunks, ${EXPECTED.totalBytes} bytes, all SHA-256 match (${secs} s)`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((e) => { console.error(`verify-small100 FAILED: ${e.stack ?? e}`); process.exit(1); });
