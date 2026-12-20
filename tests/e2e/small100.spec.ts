// SMaLL-100 FR/ZH/EN end to end in Chrome against the production build. One isolated browser context for the
// whole file (its own OPFS/IndexedDB/service worker; the user's real profile is never touched).
// A: model management (explicit download, real progress, installed after reload, no re-download)
// E: recovery (pause/resume, corrupted chunk repaired alone, delete/reinstall)
// Regression: the 8 reference translations through the real worker in the browser
// B: FR→ZH subtitle translation (direct, linked, timed, editable; edits protected; resume)
// D: offline translation after install; F: privacy (no request leaves the origin, no user text sent)
import { expect, test, type BrowserContext, type Page, type Request } from '@playwright/test';
import { openApp, state } from './helpers';

test.describe.configure({ mode: 'serial' });
test.setTimeout(10 * 60_000);

const REGRESSION: [string, 'zh' | 'fr' | 'en', string][] = [
  ['Attention, une voiture arrive !', 'zh', '注意,车来了!'],
  ['Je suis arrivé à Paris hier.', 'zh', '我昨天到巴黎了。'],
  ['Le train part à huit heures.', 'zh', '火车8点开车。'],
  ['Où est la gare ?', 'en', 'Where is the station?'],
  ['我想喝一杯咖啡。', 'fr', 'Je veux boire un café.'],
  ['今天天气很好。', 'en', 'The weather is good today.'],
  ['See you tomorrow!', 'fr', 'Je te vois demain !'], // release 2 (v1: « On te reverra demain ! »)
  ['Please close the door.', 'zh', '请关门。'],
];

const HOST = new URL(process.env.E2E_BASE_URL ?? 'http://localhost:4173').hostname;
const SAME = ['localhost', '127.0.0.1', HOST];
let context: BrowserContext;
let page: Page;
const requests: Request[] = [];
const errors: string[] = [];
const partRequests = () => requests.filter((r) => /\.part\d+$/.test(r.url()));

async function openModels() {
  if (!(await page.getByTestId('ai-dialog').isVisible())) {
    await page.getByTestId('menu-ai').click();
    await page.getByTestId('menu-ai-open').click();
  }
  await page.getByTestId('ai-tab-models').click();
  await expect(page.getByTestId('model-small100')).toBeVisible();
}
const card = () => page.getByTestId('model-small100');

test.beforeAll(async ({ browser }) => {
  context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  page = await context.newPage();
  page.on('request', (r) => requests.push(r));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
  await openApp(page);
});
test.afterAll(async () => { console.log('console errors:', JSON.stringify(errors.slice(0, 20))); await context.close(); });

test('A: SMaLL-100 is listed; nothing is downloaded until the user confirms; real progress; pause/resume', async () => {
  await openModels();
  await expect(card()).toContainText('SMaLL-100');
  await expect(page.getByTestId('small100-size')).toContainText('249.6 MB (238.0 MiB)');
  // Recommended as part of the bundle (Whisper small + SMaLL-100).
  await expect(page.getByTestId('bundle-small100')).toContainText('SMaLL-100');
  await expect(card()).toHaveAttribute('data-status', 'not-installed');
  expect(partRequests()).toEqual([]);
  // Throttle so pause can be exercised mid-download (real transfer, real bytes).
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 20, downloadThroughput: 40 * 1024 * 1024, uploadThroughput: -1 });
  await page.getByTestId('small100-download').click();
  await expect(page.getByTestId('small100-consent')).toContainText(HOST);
  await page.getByTestId('small100-consent-accept').click();
  await expect(card()).toHaveAttribute('data-status', 'downloading');
  const percents: number[] = [];
  for (let i = 0; i < 20 && percents.length < 3; i++) {
    const p = parseFloat((await page.getByTestId('small100-percent').textContent()) ?? '0');
    if (p > 0 && !percents.includes(p)) percents.push(p);
    await page.waitForTimeout(250);
  }
  expect(percents.length).toBeGreaterThan(1);
  expect([...percents].sort((a, b) => a - b)).toEqual(percents);
  await page.getByTestId('small100-pause').click();
  await expect(card()).toHaveAttribute('data-status', 'paused');
  const pausedAt = partRequests().length;
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await page.getByTestId('small100-resume').click();
  await expect(card()).toHaveAttribute('data-status', 'installed', { timeout: 5 * 60_000 });
  const total = partRequests().length;
  console.log(`chunk requests: ${pausedAt} before pause (incl. interrupted), ${total} in total for 19 chunks`);
  expect(total).toBeLessThan(19 + 4); // at most the 3 interrupted transfers are fetched again
  expect(new Set(partRequests().map((r) => r.url())).size).toBe(19);
});

test('A: stays installed after a reload and is not downloaded again', async () => {
  const before = partRequests().length;
  await page.reload();
  await expect(page.getByTestId('app')).toBeVisible();
  await openModels();
  await expect(card()).toHaveAttribute('data-status', 'installed');
  await expect(page.getByTestId('small100-stored')).toContainText(/OPFS/);
  expect(partRequests().length).toBe(before);
});

test('regression: the 8 reference translations through the browser worker', async () => {
  await openModels();
  const fetched = partRequests().length;
  const rows: string[] = [];
  for (const [input, target, expected] of REGRESSION) {
    await page.getByTestId('small100-test-input').fill(input);
    await page.getByTestId('small100-test-target').selectOption(target);
    const t0 = Date.now();
    await page.getByTestId('small100-test-run').click();
    await expect(page.getByTestId('small100-test-output')).toHaveText(expected, { timeout: 120_000 });
    rows.push(`${Date.now() - t0} ms  ${target}  ${input} → ${expected}`);
  }
  console.log(rows.join('\n'));
  expect(partRequests().length).toBe(fetched); // loaded from OPFS, not from the network
});

test('B: French subtitles translated directly to Chinese, linked, timed, editable, edits protected', async () => {
  await page.keyboard.press('Escape');
  const srt = ['Bonjour à tous.', "Aujourd'hui, nous allons visiter le musée.", 'Il ouvre à neuf heures.', 'Les billets coûtent douze euros.',
    "- Tu viens ?\n- Oui, j'arrive.", 'GUIDE : Suivez-moi, s\'il vous plaît.',
    'Nous avons marché pendant des heures dans les rues de la vieille ville, en regardant les façades, les fontaines et les petites boutiques, puis nous nous sommes arrêtés dans un café pour boire un chocolat chaud avant de reprendre le train du soir vers Paris.']
    .map((t, i) => `${i + 1}\n00:00:${String(i * 3).padStart(2, '0')},000 --> 00:00:${String(i * 3 + 2).padStart(2, '0')},500\n${t}\n`).join('\n');
  await page.getByTestId('file-input').setInputFiles([{ name: 'visite.fr.srt', mimeType: 'application/x-subrip', buffer: Buffer.from(srt) }]);
  await expect.poll(async () => (await state(page)).project.cues.filter((c) => c.language === 'fr').length).toBe(7);
  const opusBefore = requests.filter((r) => r.url().includes('/ai-runtime/') || r.url().includes('huggingface')).length;
  await page.getByTestId('menu-ai').click();
  await page.getByTestId('menu-ai-open').click();
  await page.getByTestId('ai-tab-translate').click();
  await page.getByTestId('ai-from').selectOption('fr');
  await page.getByTestId('ai-to').selectOption('zh');
  await expect(page.getByTestId('ai-engine')).toHaveValue('auto');
  await expect(page.getByTestId('ai-engine-auto')).toContainText('SMaLL-100');
  const t0 = Date.now();
  await page.getByTestId('ai-translate').click();
  await expect.poll(async () => (await state(page)).project.cues.filter((c) => c.language === 'zh').length, { timeout: 180_000 }).toBe(7);
  console.log(`7 cues fr→zh (one long, split): ${Date.now() - t0} ms`);
  await expect(page.getByTestId('ai-dialog')).toBeHidden();
  const s = await state(page);
  const fr = s.project.cues.filter((c) => c.language === 'fr');
  const zh = s.project.cues.filter((c) => c.language === 'zh') as (typeof fr[number] & { sourceID?: string; mt?: string; review?: string[] })[];
  for (const c of zh) {
    const src = fr.find((f) => f.id === c.sourceID)!;
    expect(src).toBeTruthy();
    expect([c.start, c.end]).toEqual([src.start, src.end]);
    expect(c.text.trim()).not.toBe('');
    expect(c.mt).toBe(c.text);
  }
  console.log(zh.map((c) => `${fr.find((f) => f.id === c.sourceID)!.text.replace(/\n/g, ' / ')} → ${c.text.replace(/\n/g, ' / ')}${c.review ? ` [${c.review}]` : ''}`).join('\n'));
  expect(zh.find((c) => c.sourceID === fr[4].id)!.text).toMatch(/^- .+\n- .+/);
  expect(zh.find((c) => c.sourceID === fr[5].id)!.text.startsWith('GUIDE : ')).toBe(true);
  // No OPUS-MT runtime or model (English pivot) was used, and nothing left the origin.
  expect(requests.filter((r) => r.url().includes('/ai-runtime/') || r.url().includes('huggingface')).length).toBe(opusBefore);

  // Edit one Chinese subtitle by hand in the inspector (typing does not trigger timeline shortcuts).
  await page.keyboard.press('Escape');
  const target = zh[0];
  await page.evaluate((id) => (window as unknown as { __vew: { state(): { select(s: object): void } } }).__vew.state().select({ kind: 'cue', ids: [id] }), target.id);
  const box = page.getByTestId('cue-text');
  await expect(box).toBeVisible();
  const cuesBefore = (await state(page)).project.cues.length;
  await box.fill('大家好！（人工修改）');
  await box.press('Space'); await box.press('Backspace');
  await box.press('ControlOrMeta+Enter');
  await expect.poll(async () => (await state(page)).project.cues.find((c) => c.id === target.id)?.text).toBe('大家好！（人工修改）');
  expect((await state(page)).project.cues.length).toBe(cuesBefore);

  // Retranslate everything: the hand edit is kept unless explicitly allowed.
  await page.getByTestId('menu-ai').click();
  await page.getByTestId('menu-ai-open').click();
  await page.getByTestId('ai-tab-translate').click();
  await page.getByTestId('ai-from').selectOption('fr');
  await page.getByTestId('ai-to').selectOption('zh');
  await expect(page.getByTestId('ai-overwrite-edited')).toBeVisible();
  await page.getByTestId('ai-translate').click();
  // A completed translation closes the dialog.
  await expect(page.getByTestId('ai-dialog')).toBeHidden({ timeout: 180_000 });
  await expect.poll(async () => (await state(page)).project.cues.filter((c) => c.language === 'zh').length, { timeout: 180_000 }).toBe(7);
  expect((await state(page)).project.cues.some((c) => c.text === '大家好！（人工修改）')).toBe(true);

  // Undo / redo restore the previous translation state.
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+z');
  await page.keyboard.press('ControlOrMeta+Shift+z');
  expect((await state(page)).project.cues.filter((c) => c.language === 'zh').length).toBe(7);
});

test('E: a corrupted chunk is detected and repaired alone; delete and reinstall', async () => {
  // Damage one stored chunk directly in OPFS (isolated test profile).
  await page.evaluate(async () => {
    const dir = await (await (await (await navigator.storage.getDirectory()).getDirectoryHandle('vew-models')).getDirectoryHandle('small100-fr-zh-en')).getDirectoryHandle('v2');
    const h = await dir.getFileHandle('decoder.onnx.part002');
    const bytes = new Uint8Array(await (await h.getFile()).arrayBuffer());
    bytes[1234] ^= 0xff;
    const w = await h.createWritable(); await w.write(bytes); await w.close();
  });
  await page.reload();
  await openModels();
  const before = partRequests().length;
  await page.getByTestId('small100-test-run').click();
  await expect(card()).toHaveAttribute('data-status', 'error', { timeout: 120_000 });
  await expect(page.getByTestId('small100-retry')).toContainText('1');
  await page.getByTestId('small100-retry').click();
  await expect(card()).toHaveAttribute('data-status', 'installed', { timeout: 120_000 });
  expect(partRequests().slice(before).map((r) => r.url().split('/').pop())).toEqual(['decoder.onnx.part002']);
  await page.getByTestId('small100-test-input').fill('Je suis arrivé à Paris hier.');
  await page.getByTestId('small100-test-target').selectOption('zh');
  await page.getByTestId('small100-test-run').click();
  await expect(page.getByTestId('small100-test-output')).toHaveText('我昨天到巴黎了。', { timeout: 120_000 });

  // Delete keeps projects and subtitles.
  const cues = (await state(page)).project.cues.length;
  await page.getByTestId('small100-delete').click();
  // In-app dialog, on top of the AI dialog: Esc closes only the confirmation.
  await expect(page.getByTestId('confirm-items')).toHaveText('249.6 MB (238.0 MiB)');
  await expect(page.getByTestId('confirm-permanent')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('confirm-dialog')).toBeHidden();
  await expect(page.getByTestId('ai-dialog')).toBeVisible();
  await expect(card()).toHaveAttribute('data-status', 'installed');
  await page.getByTestId('small100-delete').click();
  await page.getByTestId('confirm-ok').click();
  await expect(card()).toHaveAttribute('data-status', 'not-installed');
  expect((await state(page)).project.cues.length).toBe(cues);
  const left = await page.evaluate(async () => { try { await (await (await navigator.storage.getDirectory()).getDirectoryHandle('vew-models')).getDirectoryHandle('small100-fr-zh-en').then((d) => d.getDirectoryHandle('v2')); return true; } catch { return false; } });
  expect(left).toBe(false);
  // With SMaLL-100 explicitly chosen and not installed, translation is blocked (no silent switch to OPUS-MT).
  await page.getByTestId('ai-tab-translate').click();
  await page.getByTestId('ai-engine').selectOption('small100');
  await expect(page.getByTestId('ai-engine-blocker')).toContainText('SMaLL-100');
  await page.getByTestId('ai-engine').selectOption('auto');
  // Reinstall.
  await openModels();
  await page.getByTestId('small100-download').click();
  await page.getByTestId('small100-consent-accept').click();
  await expect(card()).toHaveAttribute('data-status', 'installed', { timeout: 5 * 60_000 });
});

test('D + F: offline translation after install; nothing leaves the origin and no user text is sent', async () => {
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await page.reload();
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  // Warm runtime cache once online (done automatically after install too).
  await openModels();
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByTestId('app')).toBeVisible();
  await openModels();
  await expect(card()).toHaveAttribute('data-status', 'installed');
  const mark = requests.length;
  await page.getByTestId('small100-test-input').fill('Le train part à huit heures.');
  await page.getByTestId('small100-test-target').selectOption('zh');
  await page.getByTestId('small100-test-run').click();
  await expect(page.getByTestId('small100-test-output')).toHaveText('火车8点开车。', { timeout: 120_000 });
  await context.setOffline(false);
  const during = requests.slice(mark);
  console.log('requests during offline translation:', during.map((r) => new URL(r.url()).pathname).join(', ') || 'none');
  // Privacy over the whole session.
  const external = requests.filter((r) => { const u = new URL(r.url()); return u.protocol.startsWith('http') && !SAME.includes(u.hostname); });
  expect(external.map((r) => r.url())).toEqual([]);
  const withBody = requests.filter((r) => r.postData() && !r.url().startsWith('blob:') && !r.url().startsWith('data:'));
  expect(withBody.map((r) => `${r.method()} ${r.url()}`)).toEqual([]);
  expect(requests.every((r) => r.method() === 'GET' || r.url().startsWith('blob:') || r.url().startsWith('data:'))).toBe(true);
  for (const r of requests) expect(decodeURIComponent(r.url())).not.toMatch(/musée|Paris hier|train part/);
});
