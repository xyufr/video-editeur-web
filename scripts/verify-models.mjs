#!/usr/bin/env node
// Verifies the self-hosted model assets byte for byte (both packages, or one with --only <id>).
//
//   npm run models:verify                         # source assets in public/
//   npm run models:verify -- --dist               # production build output in dist/
//   npm run models:verify -- --dir some/folder    # any folder that contains models/…
//   npm run verify:production                     # the live site (https://video-editor.xyufr.com)
//   npm run models:verify -- --base-url https://…  # any deployment
//
// For each model: the manifest's pinned SHA-256 and identity, every chunk's size and SHA-256 (in order), every
// reconstructed logical file's size and SHA-256, the total size, the number of weight chunks, chunk ≤ 20 MiB,
// every runtime/support file, and no asset over the 25 MiB Cloudflare limit. Also /models/catalog.json.
// Over HTTP: status, Content-Type per extension, no compression on chunks, CORP, a missing model file is not
// taken for a model file, the test pages' CSP, and the site's isolation headers. Exit code 1 on any failure.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCatalog, CLOUDFLARE_MAX_ASSET, MAX_PART_BYTES, MODELS } from './models.config.mjs';

const CONTENT_TYPES = { '.mjs': /javascript/, '.js': /javascript/, '.wasm': /^application\/wasm/, '.json': /^application\/json/, '.html': /^text\/html/, '.txt': /^text\/plain/ };
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const mib = (n) => `${(n / 1048576).toFixed(1)} MiB`;

/** Runs every check for one model against a byte source; `read(path)` returns a Buffer or throws. */
export async function verifyModel(spec, read, { log = console.log, http } = {}) {
  const errors = [];
  const fail = (msg) => { errors.push(msg); log(`  ✗ ${msg}`); };
  const ok = (msg) => log(`  ✓ ${msg}`);

  const manifestBytes = await read('manifest.json');
  const manifestSha = sha256(manifestBytes);
  if (manifestSha === spec.manifestSha256) ok(`manifest.json SHA-256 ${manifestSha}`);
  else fail(`manifest.json SHA-256 ${manifestSha} ≠ expected ${spec.manifestSha256}`);
  const manifest = JSON.parse(manifestBytes.toString('utf8'));
  if (!spec.manifestCheck(manifest)) fail(`manifest identity (${manifest.id}/${manifest.version}) does not match ${spec.id}`);

  const parts = Object.values(manifest.files).flatMap((f) => f.parts);
  const weight = parts.filter((p) => spec.weightChunks.match(p.path));
  if (weight.length === spec.weightChunks.count) ok(`${weight.length} weight chunks listed (${parts.length} files in all)`);
  else fail(`${weight.length} weight chunks listed, expected ${spec.weightChunks.count}`);
  const total = Object.values(manifest.files).reduce((n, f) => n + f.bytes, 0);
  if (total === spec.totalBytes && manifest.totalBytes === spec.totalBytes) ok(`total model size ${total} bytes (${mib(total)})`);
  else fail(`total model size ${total} / manifest ${manifest.totalBytes}, expected ${spec.totalBytes}`);

  let largest = 0;
  const sizes = new Map();
  for (const [name, file] of Object.entries(manifest.files)) {
    const expected = spec.logical?.[name];
    if (expected && (expected.bytes !== file.bytes || expected.sha256 !== file.sha256 || expected.parts !== file.parts.length)) fail(`${name}: manifest entry differs from the pinned original (${file.bytes} bytes, ${file.parts.length} chunks)`);
    const whole = [];
    for (const part of file.parts) {
      let buf;
      try { buf = await read(part.path); } catch (e) { fail(`${part.path}: ${e.message}`); continue; }
      largest = Math.max(largest, buf.length);
      sizes.set(part.path, buf.length);
      if (part.bytes > MAX_PART_BYTES) fail(`${part.path} listed as ${part.bytes} bytes (> 20 MiB)`);
      if (buf.length !== part.bytes) { fail(`${part.path}: ${buf.length} bytes, expected ${part.bytes}`); continue; }
      const sum = sha256(buf);
      if (sum !== part.sha256) { fail(`${part.path}: SHA-256 ${sum} ≠ ${part.sha256}`); continue; }
      whole.push(buf);
    }
    if (whole.length !== file.parts.length) { fail(`${name}: cannot reconstruct (bad or missing chunks)`); continue; }
    const joined = Buffer.concat(whole);
    const sum = sha256(joined);
    if (joined.length === file.bytes && sum === file.sha256) ok(`${name}: ${file.parts.length} chunk(s) → ${file.bytes} bytes SHA-256 ${sum.slice(0, 16)}…`);
    else fail(`${name} reconstructed: ${joined.length} bytes SHA-256 ${sum} ≠ ${file.bytes} / ${file.sha256}`);
    if (name === 'vocab.json' && spec.vocabSize) {
      const vocab = JSON.parse(joined.toString('utf8'));
      if (vocab.pieces?.length === spec.vocabSize) ok(`vocabulary ${vocab.pieces.length} pieces`); else fail(`vocabulary ${vocab.pieces?.length} pieces, expected ${spec.vocabSize}`);
    }
  }

  let runtimeBytes = 0;
  for (const f of spec.supportFiles) {
    if (f === 'manifest.json') continue;
    try {
      const buf = await read(f);
      sizes.set(f, buf.length);
      largest = Math.max(largest, buf.length);
      if (spec.runtimeFiles.includes(f)) runtimeBytes += buf.length;
      if (!buf.length) fail(`${f} is empty`);
      if (f.endsWith('.wasm') && buf.subarray(0, 4).toString('latin1') !== '\0asm') fail(`${f} is not WebAssembly`);
    } catch (e) { fail(`${f}: ${e.message}`); }
  }
  ok(`runtime files ${runtimeBytes} bytes (${mib(runtimeBytes)})`);
  if (largest <= CLOUDFLARE_MAX_ASSET) ok(`largest asset ${largest} bytes (${mib(largest)}) ≤ 25 MiB Cloudflare limit`);
  else fail(`largest asset ${mib(largest)} exceeds the 25 MiB Cloudflare limit`);

  if (http) await http({ ok, fail, spec, parts });
  return { errors, manifest, sizes, runtimeBytes };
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
    const type = res.headers.get('content-type') ?? '';
    // The static-asset SPA fallback answers a missing path with index.html: never accept it as a model file.
    if (/text\/html/.test(type) && !p.endsWith('.html')) throw new Error(`served as ${type} (SPA fallback: file missing)`);
    const buf = Buffer.from(await res.arrayBuffer());
    responses.set(p, res.headers);
    return buf;
  };
  const http = async ({ ok, fail, spec, parts }) => {
    for (const [p, h] of responses) {
      const type = h.get('content-type') ?? '';
      const ext = p.match(/\.[a-z]+$/)?.[0] ?? '';
      if (/\.part\d+$/.test(p)) {
        if (/text\/html/.test(type)) fail(`${p} served as ${type}`);
        if (h.get('content-encoding')) fail(`${p} served with Content-Encoding ${h.get('content-encoding')}`);
      } else if (CONTENT_TYPES[ext] && !CONTENT_TYPES[ext].test(type)) fail(`${p} Content-Type "${type}"`);
    }
    const types = [...responses].map(([p, h]) => `${p.replace(/^.*\//, '').replace(/^[^.]*/, '').replace(/\.part\d+$/, '.partNNN')}=${h.get('content-type') ?? '(none)'}`);
    ok(`content types: ${[...new Set(types)].sort().join(', ')}`);
    const chunk = responses.get(parts.find((x) => /\.part\d+$/.test(x.path))?.path);
    if (chunk) {
      ok(`chunk headers: cache-control="${chunk.get('cache-control')}", corp="${chunk.get('cross-origin-resource-policy')}"`);
      if (chunk.get('cross-origin-resource-policy') !== 'same-origin') fail('chunks lack Cross-Origin-Resource-Policy: same-origin');
      if (!/immutable/.test(chunk.get('cache-control') ?? '')) fail('versioned chunks are not served as immutable');
    }
    const miss = await fetch(new URL('does-not-exist.part999', base), { cache: 'no-store' });
    const missType = miss.headers.get('content-type') ?? '';
    await miss.arrayBuffer();
    ok(`missing file → HTTP ${miss.status} ${missType} (${miss.status === 404 ? 'real 404' : 'SPA fallback; rejected by the app as text/html'})`);
    const page = await fetch(new URL('index.html', base), { cache: 'no-store' });
    await page.arrayBuffer();
    const csp = page.headers.get('content-security-policy') ?? '';
    if (spec.testPageInlineScript && !/'sha256-/.test(csp)) fail('test page CSP does not allow its inline module script (no sha256 source)');
    else ok(`test page ${page.status}, CSP ${csp.includes('huggingface') ? 'still lists huggingface' : 'same-origin only'}`);
    if (csp.includes('huggingface')) fail('CSP still allows huggingface.co');
  };
  return { read, http };
}

async function checkCatalog(readText, log) {
  const errors = [];
  try {
    const catalog = JSON.parse(await readText());
    const expected = buildCatalog();
    for (const m of expected.models) {
      const c = catalog.models?.find((x) => x.id === m.id);
      if (!c) errors.push(`catalog: ${m.id} missing`);
      else if (c.manifestSha256 !== m.manifestSha256 || c.totalBytes !== m.totalBytes || c.path !== m.path) errors.push(`catalog: ${m.id} differs`);
    }
    const bundle = catalog.bundles?.find((b) => b.id === 'fr-zh-bilingual');
    if (bundle?.totalBytes !== 739147284) errors.push(`catalog: bundle total ${bundle?.totalBytes} ≠ 739147284`);
  } catch (e) { errors.push(`catalog.json: ${e.message}`); }
  if (errors.length) errors.forEach((e) => log(`  ✗ ${e}`)); else log('  ✓ catalog.json lists both models and the 739147284-byte bundle');
  return errors;
}

async function main() {
  const args = process.argv.slice(2);
  const arg = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  const only = arg('--only');
  const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
  const started = Date.now();
  const failures = [];
  const baseUrl = arg('--base-url');
  const dir = arg('--dir') ? resolve(arg('--dir')) : join(root, args.includes('--dist') ? 'dist' : 'public');
  for (const spec of MODELS.filter((m) => !only || m.id === only)) {
    let result;
    if (baseUrl) {
      const base = new URL(`${spec.path}/`, baseUrl.replace(/\/?$/, '/'));
      console.log(`verify-models: ${spec.id} ← ${base.href}`);
      const { read, http } = httpReader(base);
      result = await verifyModel(spec, read, { http }).catch((e) => ({ errors: [e.message] }));
    } else {
      const modelDir = join(dir, spec.path);
      console.log(`verify-models: ${spec.id} ← ${modelDir}`);
      if (!existsSync(join(modelDir, 'manifest.json'))) {
        console.error(`  ✗ model assets not found. Run \`npm run models:install\` (extracts docs/model/${spec.zip.name}).`);
        failures.push(spec.id);
        continue;
      }
      result = await verifyModel(spec, fileReader(modelDir));
    }
    if (result.errors.length) failures.push(spec.id);
  }
  if (!only) {
    console.log('verify-models: catalog');
    const errs = baseUrl
      ? await checkCatalog(async () => {
        const r = await fetch(new URL('models/catalog.json', baseUrl.replace(/\/?$/, '/')), { cache: 'no-store' });
        if (!/application\/json/.test(r.headers.get('content-type') ?? '')) throw new Error(`Content-Type ${r.headers.get('content-type')}`);
        console.log(`  ✓ catalog cache-control="${r.headers.get('cache-control')}"`);
        return r.text();
      }, console.log)
      : await checkCatalog(async () => readFileSync(join(dir, 'models/catalog.json'), 'utf8'), console.log);
    if (errs.length) failures.push('catalog');
  }
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  if (failures.length) { console.error(`verify-models FAILED: ${failures.join(', ')} (${secs} s)`); process.exit(1); }
  console.log(`verify-models PASSED: ${MODELS.filter((m) => !only || m.id === only).map((m) => `${m.id} (${m.weightChunks.count} chunks, ${m.totalBytes} bytes)`).join(' + ')}, all SHA-256 match (${secs} s)`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((e) => { console.error(`verify-models FAILED: ${e.stack ?? e}`); process.exit(1); });
