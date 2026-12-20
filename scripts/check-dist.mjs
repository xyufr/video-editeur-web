// Post-build checks for Cloudflare Workers Static Assets and for the startup budget:
// - every file ≤ 25 MiB and fewer than 20,000 files (free plan limits)
// - _headers, sw.js and index.html present; CSP header present
// - nothing from the AI runtime is preloaded by index.html (no large WASM at startup)
// - no obvious secrets in the bundle
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = fileURLToPath(new URL('../dist', import.meta.url));
const MAX = 25 * 1024 * 1024;
const files = [];
const walk = (d) => { for (const n of readdirSync(d)) { const f = join(d, n); if (statSync(f).isDirectory()) walk(f); else files.push(f); } };
walk(dist);
const errors = [];
let total = 0;
for (const f of files) {
  const size = statSync(f).size;
  total += size;
  if (size > MAX) errors.push(`${relative(dist, f)} is ${(size / 1048576).toFixed(1)} MiB (> 25 MiB)`);
}
if (files.length >= 20000) errors.push(`${files.length} files (limit 20,000)`);
for (const needed of ['index.html', '_headers', 'sw.js', 'manifest.webmanifest', 'version.json']) if (!files.includes(join(dist, needed))) errors.push(`missing ${needed}`);
const headers = readFileSync(join(dist, '_headers'), 'utf8');
for (const h of ['Content-Security-Policy', 'Cross-Origin-Embedder-Policy', 'X-Content-Type-Options', 'Referrer-Policy']) if (!headers.includes(h)) errors.push(`_headers lacks ${h}`);
const html = readFileSync(join(dist, 'index.html'), 'utf8');
if (/ai-runtime|transformers|onnx/i.test(html)) errors.push('index.html preloads AI runtime code');
if (/<script(?![^>]*src=)[^>]*>/i.test(html)) errors.push('index.html contains an inline script (blocked by the CSP)');
const secret = /(sk-[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|hf_[A-Za-z0-9]{30,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/;
for (const f of files.filter((f) => /\.(js|html|json|css)$/.test(f))) if (secret.test(readFileSync(f, 'utf8'))) errors.push(`possible secret in ${relative(dist, f)}`);
const initial = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+\.(?:js|css))"/g)].map((m) => m[1]);
const initialBytes = initial.reduce((n, p) => n + statSync(join(dist, p)).size, 0);
console.log(`check-dist: ${files.length} files, ${(total / 1048576).toFixed(1)} MiB total, largest ${(Math.max(...files.map((f) => statSync(f).size)) / 1048576).toFixed(1)} MiB; initial JS/CSS ${(initialBytes / 1024).toFixed(0)} KiB (${initial.length} files)`);
if (errors.length) { console.error('check-dist FAILED:\n  ' + errors.join('\n  ')); process.exit(1); }
