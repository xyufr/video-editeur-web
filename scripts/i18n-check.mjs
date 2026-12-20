// Lists t('…') keys used in src/ that have no French or Chinese translation in src/i18n/strings.ts.
// Usage: node scripts/i18n-check.mjs [--json]  (exit code 1 when something is missing)
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const src = fileURLToPath(new URL('../src', import.meta.url));
const files = [];
const walk = (d) => { for (const n of readdirSync(d)) { const f = join(d, n); if (statSync(f).isDirectory()) walk(f); else if (/\.(ts|tsx)$/.test(f)) files.push(f); } };
walk(src);
const keys = new Set();
const re = /\bt\(\s*(['"`])((?:\\.|(?!\1).)*)\1/g;
for (const f of files) for (const m of readFileSync(f, 'utf8').matchAll(re)) if (!m[2].includes('${')) keys.add(m[2].replace(/\\'/g, "'").replace(/\\"/g, '"'));
const strings = readFileSync(join(src, 'i18n/strings.ts'), 'utf8');
const table = (name) => {
  const start = strings.indexOf(`export const ${name}`);
  const body = strings.slice(start, strings.indexOf('\n};', start));
  const out = new Set();
  for (const m of body.matchAll(/^\s*(['"])((?:\\.|(?!\1).)*)\1\s*:/gm)) out.add(m[2].replace(/\\'/g, "'").replace(/\\"/g, '"'));
  return out;
};
const fr = table('FR'), zh = table('ZH');
const missing = { fr: [...keys].filter((k) => !fr.has(k)), zh: [...keys].filter((k) => !zh.has(k)) };
if (process.argv.includes('--json')) console.log(JSON.stringify([...keys].sort(), null, 1));
else {
  console.log(`i18n: ${keys.size} keys; missing FR ${missing.fr.length}, ZH ${missing.zh.length}`);
  for (const k of missing.fr.slice(0, 20)) console.log('  FR missing:', k);
  for (const k of missing.zh.slice(0, 20)) console.log('  ZH missing:', k);
}
process.exit(missing.fr.length || missing.zh.length ? 1 : 0);
