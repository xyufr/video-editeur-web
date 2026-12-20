#!/usr/bin/env node
// Measures SMaLL-100 in a real browser (installed Google Chrome, fresh isolated profile) against a running site:
//   node scripts/bench-small100.mjs [baseUrl] [--cues 10,100,500] [--headed]
// Default base URL: http://localhost:8787 (npx wrangler dev, i.e. production headers). Nothing is faked:
// download, model loading and translation go through the app's UI and worker. Prints a JSON report.
import { chromium } from '@playwright/test';

const args = process.argv.slice(2);
const base = (args.find((a) => /^https?:/.test(a)) ?? 'http://localhost:8787').replace(/\/$/, '');
const sizes = (args[args.indexOf('--cues') + 1] && args.includes('--cues') ? args[args.indexOf('--cues') + 1] : '10,100,500').split(',').map(Number);

const SENTENCES = [
  'Bonjour à tous et bienvenue.', "Aujourd'hui, nous allons visiter le vieux port.", 'Le bateau part à dix heures.', 'Il fait très beau ce matin.',
  'Regardez les maisons colorées sur la colline.', 'Ce marché existe depuis plus de deux cents ans.', 'Les pêcheurs vendent leurs poissons ici.',
  "Nous allons déjeuner dans un petit restaurant.", 'Le chef prépare une soupe de poisson.', "Après le repas, on marchera jusqu'au phare.",
  'Attention, le chemin est glissant.', "Vous pouvez prendre des photos, mais pas avec le flash.", 'Le musée ferme à dix-huit heures.',
  'Les billets coûtent huit euros pour les adultes.', "C'est gratuit pour les enfants de moins de douze ans.", 'Merci beaucoup et à demain !',
];
const srt = (n) => Array.from({ length: n }, (_, i) => {
  const t = (ms) => { const d = new Date(ms); return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}:${String(d.getUTCSeconds()).padStart(2, '0')},${String(d.getUTCMilliseconds()).padStart(3, '0')}`; };
  return `${i + 1}\n${t(i * 3000)} --> ${t(i * 3000 + 2500)}\n${SENTENCES[i % SENTENCES.length]}\n`;
}).join('\n');

const browser = await chromium.launch({ channel: 'chrome', headless: !args.includes('--headed') });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
const report = { base, browser: `Chrome ${browser.version()}`, date: new Date().toISOString() };
const ms = (t0) => Math.round(performance.now() - t0);

async function openModels() {
  if (!(await page.getByTestId('ai-dialog').isVisible())) { await page.getByTestId('menu-ai').click(); await page.getByTestId('menu-ai-open').click(); }
  await page.getByTestId('ai-tab-models').click();
}
async function testTranslate(text, target) {
  await page.getByTestId('small100-test-input').fill(text);
  await page.getByTestId('small100-test-target').selectOption(target);
  const t0 = performance.now();
  await page.getByTestId('small100-test-run').click();
  await page.waitForFunction(() => document.querySelector('[data-testid="small100-test-output"]')?.textContent, null, { timeout: 300_000 });
  const out = await page.getByTestId('small100-test-output').textContent();
  await page.waitForFunction(() => !document.querySelector('[data-testid="small100-test-run"]')?.disabled);
  return { ms: ms(t0), out };
}
async function memoryMB() {
  return page.evaluate(async () => {
    if (!crossOriginIsolated || !performance.measureUserAgentSpecificMemory) return null;
    const m = await performance.measureUserAgentSpecificMemory();
    return Math.round(m.bytes / 1e6);
  }).catch(() => null);
}

await page.goto(base);
await page.evaluate(() => { localStorage.setItem('vew.prefs.v1', JSON.stringify({ lang: 'en' })); localStorage.setItem('vew.test', '1'); });
await page.reload();
await page.getByTestId('app').waitFor();
report.crossOriginIsolated = await page.evaluate(() => crossOriginIsolated);
report.memoryBeforeMB = await memoryMB();

await openModels();
let t0 = performance.now();
await page.getByTestId('small100-download').click();
await page.getByTestId('small100-consent-accept').click();
await page.waitForSelector('[data-testid="model-small100"][data-status="installed"]', { timeout: 30 * 60_000 });
report.downloadAndVerifyMs = ms(t0);
report.downloadBytes = 249552530;

report.firstTranslationColdMs = (await testTranslate('Je suis arrivé à Paris hier.', 'zh')).ms;
report.memoryLoadedMB = await memoryMB();
const warm = [];
for (const s of ['Le train part à huit heures.', 'Attention, une voiture arrive !', 'Où est la gare ?']) warm.push(await testTranslate(s, s.startsWith('Où') ? 'en' : 'zh'));
report.subsequentTranslationMs = warm.map((w) => w.ms);

// Cached load: reload the page (worker and memory gone), model comes from OPFS.
await page.reload();
await page.getByTestId('app').waitFor();
await openModels();
await page.waitForSelector('[data-testid="model-small100"][data-status="installed"]');
report.firstTranslationAfterReloadMs = (await testTranslate('Je suis arrivé à Paris hier.', 'zh')).ms;
await page.keyboard.press('Escape');

report.batches = [];
for (const n of sizes) {
  await page.evaluate(() => (window).__vew.state().apply((p) => ({ ...p, cues: [], duration: 0 })));
  await page.getByTestId('file-input').setInputFiles([{ name: `bench-${n}.fr.srt`, mimeType: 'application/x-subrip', buffer: Buffer.from(srt(n)) }]);
  await page.waitForFunction((k) => (window).__vew.state().project.cues.filter((c) => c.language === 'fr').length === k, n);
  await page.getByTestId('menu-ai').click(); await page.getByTestId('menu-ai-open').click();
  await page.getByTestId('ai-tab-translate').click();
  await page.getByTestId('ai-from').selectOption('fr'); await page.getByTestId('ai-to').selectOption('zh');
  // Main-thread responsiveness while the worker translates: long tasks and the largest frame gap.
  await page.evaluate(() => {
    const w = window; w.__long = []; w.__gap = 0; let last = performance.now(); w.__raf = true;
    new PerformanceObserver((l) => { for (const e of l.getEntries()) w.__long.push(e.duration); }).observe({ type: 'longtask', buffered: false });
    const tick = (now) => { w.__gap = Math.max(w.__gap, now - last); last = now; if (w.__raf) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  });
  t0 = performance.now();
  await page.getByTestId('ai-translate').click();
  await page.waitForFunction((k) => (window).__vew.state().project.cues.filter((c) => c.language === 'zh').length === k, n, { timeout: 60 * 60_000 });
  const elapsed = ms(t0);
  const resp = await page.evaluate(() => { const w = window; w.__raf = false; return { longTasks: w.__long.length, longestTaskMs: Math.round(Math.max(0, ...w.__long)), maxFrameGapMs: Math.round(w.__gap) }; });
  report.batches.push({ cues: n, ms: elapsed, msPerCue: Math.round(elapsed / n), ...resp });
  console.error(`batch ${n}: ${elapsed} ms`);
  await page.keyboard.press('Escape');
}
report.memoryAfterBatchesMB = await memoryMB();
report.workers = await page.evaluate(() => performance.getEntriesByType('resource').filter((e) => e.name.includes('small100.worker')).length);
console.log(JSON.stringify(report, null, 2));
await browser.close();
