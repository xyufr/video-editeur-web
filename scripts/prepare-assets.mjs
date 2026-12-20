// Copies redistributable runtime assets from node_modules into public/ before a build or dev run.
//
// 1. Subtitle fonts (SIL OFL 1.1, from @fontsource): only the WOFF2 unicode-range subsets of the weights
//    the editor offers, plus a manifest the shared font loader uses to fetch just the subsets a text needs.
//    The same files are loaded by the preview (main thread) and the exporter (worker), so text measures
//    and renders identically in both.
// 2. ONNX Runtime Web WASM for local AI. The WebGPU/asyncify build is larger than the 25 MiB per-file limit
//    of Cloudflare Workers static assets, so it is split into parts and reassembled in the AI worker.
//
// No network access: everything comes from installed npm packages.
import { mkdirSync, readFileSync, writeFileSync, copyFileSync, rmSync, existsSync, statSync, openSync, readSync, closeSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installSmall100 } from './install-small100.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const nm = join(root, 'node_modules');
const pub = join(root, 'public');

// ---------- fonts ----------
const FAMILIES = [
  // id, CSS family registered at runtime, package, [weight, style][], subset filter
  { id: 'noto-sans', family: 'VE Noto Sans', pkg: '@fontsource/noto-sans', faces: [[400, 'normal'], [700, 'normal'], [400, 'italic']] },
  { id: 'noto-sans-sc', family: 'VE Noto Sans SC', pkg: '@fontsource/noto-sans-sc', faces: [[400, 'normal'], [700, 'normal']] },
  { id: 'roboto-condensed', family: 'VE Roboto Condensed', pkg: '@fontsource/roboto-condensed', faces: [[400, 'normal'], [700, 'normal'], [400, 'italic']] },
];

function parseRanges(text) {
  return text.split(',').map((part) => {
    const r = part.trim().replace(/^U\+/i, '');
    if (r.includes('-')) {
      const [a, b] = r.split('-');
      return [parseInt(a, 16), parseInt(b, 16)];
    }
    if (r.includes('?')) {
      return [parseInt(r.replace(/\?/g, '0'), 16), parseInt(r.replace(/\?/g, 'f'), 16)];
    }
    const v = parseInt(r, 16);
    return [v, v];
  });
}

const fontsOut = join(pub, 'fonts');
rmSync(fontsOut, { recursive: true, force: true });
mkdirSync(fontsOut, { recursive: true });
const manifest = { version: 1, families: [] };
let fontBytes = 0;
for (const fam of FAMILIES) {
  const pkgDir = join(nm, fam.pkg);
  const entry = { id: fam.id, family: fam.family, faces: [] };
  for (const [weight, style] of fam.faces) {
    const cssName = style === 'italic' ? `${weight}-italic.css` : `${weight}.css`;
    const css = readFileSync(join(pkgDir, cssName), 'utf8');
    const blocks = css.split('@font-face').slice(1);
    const subsets = [];
    for (const block of blocks) {
      const src = /url\(\.\/files\/([^)]+\.woff2)\)/.exec(block);
      const range = /unicode-range:\s*([^;]+);/.exec(block);
      if (!src) continue;
      const file = src[1];
      copyFileSync(join(pkgDir, 'files', file), join(fontsOut, file));
      fontBytes += statSync(join(fontsOut, file)).size;
      subsets.push({ file, ranges: range ? parseRanges(range[1]) : [[0, 0x10ffff]] });
    }
    entry.faces.push({ weight, style, subsets });
  }
  manifest.families.push(entry);
}
writeFileSync(join(fontsOut, 'manifest.json'), JSON.stringify(manifest));
writeFileSync(join(fontsOut, 'LICENSE-OFL.txt'), readFileSync(join(nm, '@fontsource/noto-sans-sc/LICENSE'), 'utf8'));

// ---------- ONNX Runtime Web (local AI) ----------
const ortDist = join(nm, 'onnxruntime-web', 'dist');
const aiOut = join(pub, 'ai-runtime');
rmSync(aiOut, { recursive: true, force: true });
mkdirSync(aiOut, { recursive: true });
const PART = 20 * 1024 * 1024; // well below the 25 MiB Cloudflare asset limit
const ortManifest = { version: JSON.parse(readFileSync(join(nm, 'onnxruntime-web/package.json'), 'utf8')).version, builds: {} };
for (const build of ['ort-wasm-simd-threaded.asyncify', 'ort-wasm-simd-threaded']) {
  const wasm = join(ortDist, `${build}.wasm`);
  const mjs = join(ortDist, `${build}.mjs`);
  if (!existsSync(wasm) || !existsSync(mjs)) throw new Error(`Missing ONNX Runtime build ${build}`);
  copyFileSync(mjs, join(aiOut, `${build}.mjs`));
  const size = statSync(wasm).size;
  const parts = [];
  const fd = openSync(wasm, 'r');
  for (let offset = 0, i = 0; offset < size; offset += PART, i++) {
    const length = Math.min(PART, size - offset);
    const buf = Buffer.alloc(length);
    readSync(fd, buf, 0, length, offset);
    const name = `${build}.wasm.part${i}`;
    writeFileSync(join(aiOut, name), buf);
    parts.push(name);
  }
  closeSync(fd);
  ortManifest.builds[build] = { mjs: `${build}.mjs`, parts, size };
}
writeFileSync(join(aiOut, 'manifest.json'), JSON.stringify(ortManifest));
writeFileSync(join(aiOut, 'LICENSE-onnxruntime.txt'), 'ONNX Runtime Web is licensed under the MIT License. Copyright (c) Microsoft Corporation. See https://github.com/microsoft/onnxruntime/blob/main/LICENSE\n');

console.log(`prepare-assets: fonts ${(fontBytes / 1e6).toFixed(1)} MB in ${manifest.families.reduce((n, f) => n + f.faces.reduce((m, x) => m + x.subsets.length, 0), 0)} subsets; ONNX Runtime ${ortManifest.version}`);

// ---------- SMaLL-100 FR/ZH/EN translation model (static assets, verified byte for byte) ----------
await installSmall100();
