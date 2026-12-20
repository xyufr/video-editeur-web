#!/usr/bin/env node
// Installs the self-hosted model packages into public/models/ from the supplied ZIPs in docs/model/
// (paths can be overridden with WHISPER_ZIP / SMALL100_ZIP), then writes public/models/catalog.json.
//
//   npm run models:install            # installs what is missing or fails verification
//   npm run models:install -- --force # reinstalls both
//
// For each package: the ZIP's size and SHA-256 are checked, the archive is tested, member names are checked
// (no absolute paths, no "..", only the expected model directory), ONLY public/<model path>/ is extracted into
// a fresh temporary directory, the extracted files are verified chunk by chunk, and only then copied into
// public/. Files are copied byte for byte: nothing is renamed, regenerated or re-quantized. The packages'
// standalone index.html, _headers and wrangler.jsonc are never extracted. Neither the ZIPs nor public/models
// are committed to Git. Runs from prepare-assets on every build.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCatalog, MODELS } from './models.config.mjs';
import { verifyModel } from './verify-models.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const fileSha = (f) => new Promise((ok, ko) => {
  const h = createHash('sha256');
  createReadStream(f).on('data', (d) => h.update(d)).on('end', () => ok(h.digest('hex'))).on('error', ko);
});
const quiet = { log: () => {} };
const reader = (dir) => async (p) => readFileSync(join(dir, p));

async function installOne(spec, force) {
  const target = join(root, 'public', spec.path);
  if (!force && existsSync(join(target, 'manifest.json'))) {
    const { errors } = await verifyModel(spec, reader(target), quiet).catch((e) => ({ errors: [e.message] }));
    if (!errors.length) { console.log(`models: ${spec.id} already installed and verified`); return true; }
    console.log(`models: ${spec.id} fails verification (${errors[0]}); reinstalling`);
  }
  const zip = resolve(process.env[spec.zip.env] ?? join(root, 'docs/model', spec.zip.name));
  if (!existsSync(zip)) { console.warn(`models: ${spec.zip.name} not found at ${zip}`); return false; }
  const size = statSync(zip).size;
  if (size !== spec.zip.bytes) throw new Error(`models: ${zip} is ${size} bytes, expected ${spec.zip.bytes}`);
  const sum = await fileSha(zip);
  if (spec.zip.sha256 && sum !== spec.zip.sha256) throw new Error(`models: ${spec.zip.name} SHA-256 ${sum} ≠ ${spec.zip.sha256}`);
  console.log(`models: ${spec.zip.name} verified (${size} bytes, SHA-256 ${sum})`);
  // Safe extraction: every member must be a plain relative path; only the model directory is extracted.
  const members = execFileSync('unzip', ['-Z1', zip], { encoding: 'utf8', maxBuffer: 1 << 24 }).split('\n').filter(Boolean);
  for (const m of members) if (m.startsWith('/') || m.split('/').includes('..') || m.includes('\\')) throw new Error(`models: unsafe archive member ${m}`);
  const zipRoot = spec.zip.root ?? spec.path; // directory inside the archive
  const prefix = `public/${zipRoot}/`;
  if (!members.some((m) => m.startsWith(prefix))) throw new Error(`models: ${spec.zip.name} has no ${prefix}`);
  execFileSync('unzip', ['-tq', zip], { stdio: ['ignore', 'pipe', 'inherit'] });
  const tmp = mkdtempSync(join(tmpdir(), `${spec.id}-`));
  try {
    execFileSync('unzip', ['-q', '-o', zip, `${prefix}*`, '-d', tmp], { stdio: 'inherit' });
    const extracted = join(tmp, 'public', zipRoot);
    const { errors } = await verifyModel(spec, reader(extracted), quiet);
    if (errors.length) throw new Error(`models: extracted ${spec.id} fails verification: ${errors.join('; ')}`);
    rmSync(target, { recursive: true, force: true });
    mkdirSync(join(target, '..'), { recursive: true });
    cpSync(extracted, target, { recursive: true });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  const { errors } = await verifyModel(spec, reader(target), quiet);
  if (errors.length) throw new Error(`models: installed ${spec.id} fails verification: ${errors.join('; ')}`);
  console.log(`models: ${spec.id} installed into public/${spec.path} (${spec.weightChunks.count} chunks verified)`);
  return true;
}

export async function installModels({ force = false } = {}) {
  const results = [];
  for (const spec of MODELS) results.push(await installOne(spec, force));
  const sizes = {};
  for (const spec of MODELS) {
    const dir = join(root, 'public', spec.path);
    if (existsSync(dir)) sizes[spec.id] = spec.runtimeFiles.reduce((n, f) => n + (existsSync(join(dir, f)) ? statSync(join(dir, f)).size : 0), 0);
  }
  mkdirSync(join(root, 'public/models'), { recursive: true });
  writeFileSync(join(root, 'public/models/catalog.json'), JSON.stringify(buildCatalog(sizes), null, 2) + '\n');
  return results.every(Boolean);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  installModels({ force: process.argv.includes('--force') }).then((ok) => process.exit(ok ? 0 : 1), (e) => { console.error(e.message ?? e); process.exit(1); });
}
