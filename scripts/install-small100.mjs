#!/usr/bin/env node
// Installs the SMaLL-100 static assets into public/models/small100-fr-zh-en/v1/ from the supplied package
// docs/model/SMaLL100-Cloudflare-v1.zip (or the path given as the first argument / SMALL100_ZIP).
//
// The ZIP's size and SHA-256 are checked first, only public/models/small100-fr-zh-en/v1/ is extracted (no test
// reports, Colab scripts or the standalone wrangler.jsonc), and the result is verified chunk by chunk. Files
// are copied byte for byte: nothing is renamed, regenerated or re-quantized. Neither the ZIP nor the extracted
// model is committed to Git (see .gitignore). Runs automatically from prepare-assets when the model is missing.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, createReadStream, existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MODEL_PATH, verifyModel } from './verify-small100-model.mjs';

const ZIP_SHA256 = 'edec8294404af667777058b73b1359659a775d808725544658125466c2904e4d';
const ZIP_BYTES = 168323061;

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const target = join(root, 'public', MODEL_PATH);

const fileSha = (f) => new Promise((ok, ko) => {
  const h = createHash('sha256');
  createReadStream(f).on('data', (d) => h.update(d)).on('end', () => ok(h.digest('hex'))).on('error', ko);
});
const quiet = { log: () => {} };
const reader = (dir) => async (p) => { const { readFileSync } = await import('node:fs'); return readFileSync(join(dir, p)); };

export async function installSmall100({ force = false } = {}) {
  if (!force && existsSync(join(target, 'manifest.json'))) {
    const { errors } = await verifyModel(reader(target), quiet).catch((e) => ({ errors: [e.message] }));
    if (!errors.length) { console.log(`small100: ${MODEL_PATH} already installed and verified`); return true; }
    console.log(`small100: existing assets fail verification (${errors[0]}); reinstalling`);
  }
  const zip = resolve(process.argv.slice(2).find((a) => !a.startsWith('--')) ?? process.env.SMALL100_ZIP ?? join(root, 'docs/model/SMaLL100-Cloudflare-v1.zip'));
  if (!existsSync(zip)) {
    console.warn(`small100: package not found at ${zip}; the build will not contain the SMaLL-100 model`);
    return false;
  }
  const size = statSync(zip).size;
  if (size !== ZIP_BYTES) throw new Error(`small100: ${zip} is ${size} bytes, expected ${ZIP_BYTES}`);
  const sum = await fileSha(zip);
  if (sum !== ZIP_SHA256) throw new Error(`small100: ZIP SHA-256 ${sum} ≠ ${ZIP_SHA256}`);
  console.log(`small100: ZIP verified (${size} bytes, SHA-256 ${sum})`);
  const tmp = mkdtempSync(join(tmpdir(), 'small100-'));
  try {
    // Test the archive, then extract only the static model directory.
    execFileSync('unzip', ['-tq', zip], { stdio: ['ignore', 'pipe', 'inherit'] });
    execFileSync('unzip', ['-q', '-o', zip, `public/${MODEL_PATH}/*`, '-d', tmp], { stdio: 'inherit' });
    const extracted = join(tmp, 'public', MODEL_PATH);
    const { errors } = await verifyModel(reader(extracted), quiet);
    if (errors.length) throw new Error(`small100: extracted package fails verification: ${errors.join('; ')}`);
    rmSync(target, { recursive: true, force: true });
    cpSync(extracted, target, { recursive: true });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  const { errors } = await verifyModel(reader(target), quiet);
  if (errors.length) throw new Error(`small100: installed assets fail verification: ${errors.join('; ')}`);
  console.log(`small100: installed into public/${MODEL_PATH} (19 chunks verified)`);
  return true;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  installSmall100({ force: process.argv.includes('--force') }).then((ok) => process.exit(ok ? 0 : 1), (e) => { console.error(e.message ?? e); process.exit(1); });
}
