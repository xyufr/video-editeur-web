// Whisper small (WebGPU FP16) + the recommended bundle, end to end in installed Chrome against the production
// build, with a dedicated persistent profile in a temporary folder (its own OPFS, IndexedDB and service worker;
// the user's real profile and projects are never touched). Runs on hardware with WebGPU shader-f16 and skips
// with a clear reason elsewhere.
// A: fresh install — no model request at startup, one-click recommended bundle, real progress, SHA-256 verified
// B: persistence — reload and a full browser restart keep both models; no chunk is downloaded again
// Whisper regression — French, English, Chinese, automatic detection, music without speech, a 46-second
//   recording (window boundaries), portrait video, two clips on the timeline, a trimmed clip
// D: offline — network off, reload, new project, import, transcribe, translate, edit, SRT + MP4 export
// F: privacy — every request is recorded and any non-origin request is blocked; none is attempted
import { chromium, expect, test, type BrowserContext, type Page, type Request } from '@playwright/test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ffmpegDecodes, ffprobe, fixture, state } from './helpers';

test.describe.configure({ mode: 'serial' });
test.setTimeout(10 * 60_000);

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:4173';
const ORIGIN = new URL(BASE).origin;
const profile = mkdtempSync(join(tmpdir(), 'vew-whisper-e2e-'));
let context: BrowserContext;
let page: Page;
let requests: Request[] = [];
const blocked: string[] = [];
const errors: string[] = [];
const parts = () => requests.filter((r) => /\/models\/.*\.part\d+$/.test(r.url()));

async function launch() {
  context = await chromium.launchPersistentContext(profile, {
    channel: 'chrome', baseURL: BASE, viewport: { width: 1440, height: 900 }, acceptDownloads: true,
    args: ['--enable-unsafe-webgpu', '--autoplay-policy=no-user-gesture-required'],
  });
  // Privacy: everything that is not this origin is refused and recorded (workers included).
  await context.route((url) => url.origin !== ORIGIN && !url.protocol.startsWith('blob') && !url.protocol.startsWith('data'), (route) => { blocked.push(route.request().url()); return route.abort(); });
  context.on('request', (r) => requests.push(r));
  page = context.pages()[0] ?? (await context.newPage());
  page.on('console', (m) => { if (m.type() === 'error' && !/onnxruntime|challenge-platform/.test(m.text())) errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
}

async function freshProject(first = false) {
  await page.goto('/');
  await expect(page.getByTestId('app')).toBeVisible();
  // Clean project state (the model store in OPFS is kept: it is what B checks).
  await page.evaluate(async (first) => {
    if (first) localStorage.clear();
    localStorage.setItem('vew.prefs.v1', JSON.stringify({ lang: 'en' }));
    localStorage.setItem('vew.test', '1');
    for (const d of (await indexedDB.databases?.()) ?? []) if (d.name && d.name !== 'vew-model-chunks') indexedDB.deleteDatabase(d.name);
  }, first);
  await page.reload();
  await expect(page.getByTestId('app')).toBeVisible();
}

async function importMedia(...names: string[]) {
  await page.getByTestId('file-input').setInputFiles(names.map(fixture));
  for (const n of names) await expect(page.locator(`[data-testid="media-item"][data-name="${n}"]`)).toHaveAttribute('data-status', /ready|error/, { timeout: 30_000 });
}

async function openAi(tab: 'transcribe' | 'translate' | 'bilingual' | 'models') {
  if (!(await page.getByTestId('ai-dialog').isVisible())) {
    await page.getByTestId('menu-ai').click();
    await page.getByTestId('menu-ai-open').click();
  }
  await page.getByTestId(`ai-tab-${tab}`).click();
}

/** Transcribes the timeline with the self-hosted Whisper small and returns the cues and the result toast. */
async function transcribe(language: 'fr' | 'en' | 'zh' | 'auto') {
  await openAi('transcribe');
  await expect(page.getByTestId('ai-asr')).toHaveValue('whisper-small-webgpu-fp16|webgpu');
  await page.getByTestId('ai-language').selectOption(language);
  const before = await page.getByTestId(/^toast-/).count();
  const t0 = Date.now();
  await page.getByTestId('ai-transcribe').click();
  await expect(page.getByTestId(/^toast-/)).toHaveCount(before + 1, { timeout: 5 * 60_000 });
  const toast = (await page.getByTestId(/^toast-/).last().innerText()).trim();
  const ms = Date.now() - t0;
  await page.keyboard.press('Escape');
  const cues = (await state(page)).project.cues.filter((c) => !c.trackID);
  return { cues, toast, ms };
}

let supported = true;

test.beforeAll(async () => {
  await launch();
  await page.goto('/');
  const caps = await page.evaluate(async () => {
    const a = await (navigator as Navigator & { gpu?: { requestAdapter(): Promise<{ features: Set<string>; info?: { vendor?: string; architecture?: string } } | null> } }).gpu?.requestAdapter();
    return { fp16: !!a?.features.has('shader-f16'), adapter: a?.info ? `${a.info.vendor} ${a.info.architecture}` : '' };
  });
  supported = caps.fp16;
  console.log(`WebGPU adapter: ${caps.adapter || 'none'}, shader-f16: ${caps.fp16}`);
});
test.afterAll(async () => {
  console.log('console errors:', JSON.stringify(errors.slice(0, 20)));
  console.log('blocked non-origin requests:', JSON.stringify(blocked));
  await context?.close();
  rmSync(profile, { recursive: true, force: true });
});

test('A: fresh install — nothing downloaded at startup; one-click recommended bundle with real progress', async () => {
  test.skip(!supported, 'needs WebGPU with shader-f16');
  await freshProject(true);
  await page.waitForTimeout(1500);
  expect(parts().length).toBe(0);
  await openAi('models');
  const bundle = page.getByTestId('bundle');
  await expect(bundle).toContainText('739.1 MB (704.9 MiB)');
  await expect(page.getByTestId('bundle-remaining')).toContainText('739.1 MB');
  await expect(page.getByTestId('diag-speech-recognition')).toContainText('GPU encoder (WebGPU FP16)');
  await expect(page.getByTestId('model-whisper')).toContainText('24 chunks');
  // Still nothing but manifests (5 KB + 9 KB, to show the real sizes).
  expect(parts().length).toBe(0);
  await page.getByTestId('bundle-download').click();
  await expect(page.getByTestId('bundle-consent')).toContainText(new URL(BASE).host);
  const t0 = Date.now();
  await page.getByTestId('bundle-consent-accept').click();
  // Real byte progress is shown while downloading.
  await expect(page.getByTestId('bundle-progress')).toBeVisible();
  await expect(page.getByTestId('whisper-percent')).toBeVisible();
  await expect(page.getByTestId('bundle-ready')).toBeVisible({ timeout: 8 * 60_000 });
  console.log(`bundle download + verification: ${((Date.now() - t0) / 1000).toFixed(1)} s, ${parts().length} chunk requests`);
  expect(parts().length).toBe(24 + 19); // Whisper: 24 ONNX chunks (its 11 config/tokenizer files are not split); SMaLL-100: 19
  await expect(page.getByTestId('model-whisper')).toHaveAttribute('data-status', 'installed');
  await expect(page.getByTestId('model-small100')).toHaveAttribute('data-status', 'installed');
  await expect(page.getByTestId('whisper-stored')).toContainText('OPFS');
  // Real GPU inference from the model card.
  await page.getByTestId('whisper-test-run').click();
  await expect(page.getByTestId('whisper-test-output')).toContainText('Inference OK (GPU encoder (WebGPU FP16) + CPU decoder (WASM))', { timeout: 3 * 60_000 });
  console.log(await page.getByTestId('whisper-test-output').innerText());
});

test('B: models survive a reload and a browser restart; no chunk is downloaded again', async () => {
  test.skip(!supported, 'needs WebGPU with shader-f16');
  const before = parts().length;
  await page.reload();
  await openAi('models');
  await expect(page.getByTestId('bundle-ready')).toBeVisible();
  await context.close();
  requests = [];
  await launch();
  await page.goto('/');
  await expect(page.getByTestId('app')).toBeVisible();
  await openAi('models');
  await expect(page.getByTestId('bundle-ready')).toBeVisible();
  await expect(page.getByTestId('model-whisper')).toHaveAttribute('data-status', 'installed');
  expect(before).toBeGreaterThan(0);
  expect(parts().length).toBe(0);
  await page.keyboard.press('Escape');
});

test('Whisper: French, English, Chinese and automatic detection on the GPU', async () => {
  test.skip(!supported, 'needs WebGPU with shader-f16');
  const cases: [string, 'fr' | 'en' | 'zh' | 'auto', string, RegExp][] = [
    ['speech-fr.mp4', 'fr', 'fr', /paris/i],
    ['speech-en.mp4', 'en', 'en', /museum/i],
    ['speech-zh.mp4', 'zh', 'zh', /博物[馆館]/],
    ['speech-en.mp4', 'auto', 'en', /museum/i],
    ['speech-zh.mp4', 'auto', 'zh', /博物[馆館]/],
    ['speech-fr.mp4', 'auto', 'fr', /paris/i],
  ];
  for (const [file, lang, expected, pattern] of cases) {
    await freshProject();
    await importMedia(file);
    const { cues, toast, ms } = await transcribe(lang);
    const text = cues.map((c) => c.text).join(' ');
    console.log(`${file} [${lang}] ${ms} ms → ${expected === cues[0]?.language ? '' : `language ${cues[0]?.language} · `}${text}`);
    expect(toast).toContain('GPU encoder (WebGPU FP16) + CPU decoder (WASM)');
    expect(cues.length).toBeGreaterThan(0);
    expect(cues.every((c) => c.language === expected)).toBe(true);
    expect(text).toMatch(pattern);
    const duration = (await state(page)).project.duration;
    for (let i = 0; i < cues.length; i++) {
      expect(cues[i].end).toBeGreaterThan(cues[i].start);
      expect(cues[i].end).toBeLessThanOrEqual(duration);
      if (i) expect(cues[i].start).toBeGreaterThanOrEqual(cues[i - 1].end);
    }
  }
});

test('Whisper: music without speech gives no invented subtitles', async () => {
  test.skip(!supported, 'needs WebGPU with shader-f16');
  await freshProject();
  await importMedia('music-only.mp4');
  const { cues, toast } = await transcribe('fr');
  console.log(`music-only → ${cues.length} cues · ${toast}`);
  expect(cues.map((c) => c.text).join(' ').length).toBeLessThan(40);
});

test('Whisper: a 46-second recording across window boundaries, then the model is reused', async () => {
  test.skip(!supported, 'needs WebGPU with shader-f16');
  await freshProject();
  await importMedia('speech-fr-long.mp4');
  const { cues, ms } = await transcribe('fr');
  const text = cues.map((c) => c.text).join(' ');
  console.log(`46 s of French in ${ms} ms (real-time factor ${(ms / 46_440).toFixed(3)}), ${cues.length} cues:\n${cues.map((c) => `${(c.start / 1000).toFixed(1)}–${(c.end / 1000).toFixed(1)} ${c.text}`).join('\n')}`);
  for (const word of [/Notre-Dame/i, /Seine|scène/i, /Luxembourg/i, /Louvre/i, /tour Eiffel/i, /vingt-cinq|25/i, /douze|12/i, /bonnes? visites?/i]) expect(text).toMatch(word);
  // No sentence is duplicated at the 25–30 s overlap.
  const sentences = text.split(/(?<=[.!?])\s+/).map((s) => s.trim().toLowerCase()).filter((s) => s.length > 12);
  expect(new Set(sentences).size).toBe(sentences.length);
  for (let i = 1; i < cues.length; i++) expect(cues[i].start).toBeGreaterThanOrEqual(cues[i - 1].end);
  expect(cues[cues.length - 1].end).toBeGreaterThan(40_000);
});

test('Whisper: portrait video, two clips on the timeline and a trimmed clip', async () => {
  test.skip(!supported, 'needs WebGPU with shader-f16');
  await freshProject();
  await importMedia('speech-fr-portrait.mp4');
  let r = await transcribe('fr');
  console.log(`portrait → ${r.cues.map((c) => c.text).join(' ')}`);
  expect(r.cues.map((c) => c.text).join(' ')).toMatch(/vertical/i);

  // Two clips: the second clip's speech gets timeline times after the first clip.
  await freshProject();
  await importMedia('speech-fr.mp4', 'speech-en.mp4');
  let s = await state(page);
  if ((s.project.videoClips?.length ?? 0) < 2) {
    await page.locator('[data-testid="media-item"][data-name="speech-en.mp4"]').dblclick();
    s = await state(page);
  }
  test.skip((s.project.videoClips?.length ?? 0) < 2, 'could not place two clips on the timeline');
  r = await transcribe('auto');
  const firstEnd = s.project.videoClips![0].sourceEnd - s.project.videoClips![0].sourceStart;
  console.log(`two clips → ${r.cues.map((c) => `${(c.start / 1000).toFixed(1)} ${c.text}`).join(' | ')}`);
  expect(r.cues.some((c) => /paris/i.test(c.text) && c.start < firstEnd)).toBe(true);
  expect(r.cues.some((c) => c.start >= firstEnd - 500)).toBe(true);

  // Trimmed clip: the first 2.6 s ("Bonjour à tous.") are cut, so they are not transcribed.
  await freshProject();
  await importMedia('speech-fr.mp4');
  await page.evaluate(() => {
    const st = (window as unknown as { __vew: { state(): { project: { videoClips: { sourceStart: number }[] }; apply(fn: (p: unknown) => unknown): void } } }).__vew.state();
    const ok = (st as unknown as { apply(fn: (p: unknown) => unknown): boolean }).apply((p) => { const q = p as { duration: number; videoClips: { sourceStart: number }[] }; return { ...q, duration: q.duration - 2600, videoClips: [{ ...q.videoClips[0], sourceStart: 2600 }, ...q.videoClips.slice(1)] }; });
    if (!ok) throw new Error('trim refused');
  });
  r = await transcribe('fr');
  const trimmed = r.cues.map((c) => c.text).join(' ');
  console.log(`trimmed → ${trimmed}`);
  expect(trimmed).toMatch(/paris/i);
  expect(trimmed).not.toMatch(/bonjour/i);
});

test('D + F: offline — reload, new project, import, transcribe, translate, edit, export SRT and MP4; no request leaves the origin', async () => {
  const info = test.info();
  test.skip(!supported, 'needs WebGPU with shader-f16');
  // Fonts and runtime files are cached through the explicit offline action first.
  await freshProject();
  await openAi('models');
  await expect(page.getByTestId('offline-ready')).toBeVisible();
  if (await page.getByTestId('offline-download').isVisible()) {
    await page.getByTestId('offline-download').click();
  }
  await expect(page.getByTestId('offline-ready')).toHaveText('Ready', { timeout: 120_000 });
  await page.keyboard.press('Escape');
  await context.setOffline(true);
  try {
    await page.reload();
    await expect(page.getByTestId('app')).toBeVisible();
    await importMedia('speech-fr.mp4');
    await openAi('bilingual');
    await expect(page.getByTestId('bi-asr')).toHaveValue('whisper-small-webgpu-fp16|webgpu');
    await expect(page.getByTestId('ai-engine-auto')).toContainText('SMaLL-100');
    const t0 = Date.now();
    await page.getByTestId('bi-start').click();
    await expect(page.getByTestId('ai-dialog')).toBeHidden({ timeout: 5 * 60_000 });
    console.log(`offline bilingual pipeline: ${Date.now() - t0} ms`);
    const s = await state(page);
    const fr = s.project.cues.filter((c) => c.language === 'fr');
    const zh = s.project.cues.filter((c) => c.language === 'zh') as (typeof fr[number] & { sourceID?: string })[];
    console.log('fr:', fr.map((c) => c.text).join(' | '));
    console.log('zh:', zh.map((c) => c.text).join(' | '));
    expect(fr.length).toBeGreaterThan(0);
    expect(zh.length).toBe(fr.length);
    for (const c of zh) {
      const src = fr.find((f) => f.id === c.sourceID)!;
      expect([c.start, c.end]).toEqual([src.start, src.end]);
    }
    expect(zh.map((c) => c.text).join('')).toMatch(/巴黎/);
    // Direct translation: neither the OPUS-MT runtime nor any English text was involved.
    expect(requests.filter((r) => r.url().includes('/ai-runtime/')).length).toBe(0);
    expect(s.project.cues.some((c) => c.language === 'en')).toBe(false);
    // Edit a Chinese subtitle offline.
    await page.evaluate((id) => (window as unknown as { __vew: { state(): { select(s: object): void } } }).__vew.state().select({ kind: 'cue', ids: [id] }), zh[0].id);
    await page.getByTestId('cue-text').fill('大家好（离线校对）');
    await page.getByTestId('cue-text').press('ControlOrMeta+Enter');
    await expect.poll(async () => (await state(page)).project.cues.find((c) => c.id === zh[0].id)?.text).toBe('大家好（离线校对）');
    await page.keyboard.press('Escape');
    // SRT export offline.
    await page.getByTestId('menu-file').click();
    await page.getByText('Export subtitles').hover();
    const dl = page.waitForEvent('download');
    await page.getByTestId('export-srt-zh').click();
    const srtPath = info.outputPath('offline-zh.srt');
    await (await dl).saveAs(srtPath);
    expect(readFileSync(srtPath, 'utf8')).toContain('大家好（离线校对）');
    // MP4 export offline, both languages burned in.
    await page.getByTestId('export-open').click();
    const download = page.waitForEvent('download', { timeout: 150_000 });
    await page.getByTestId('export-start').click();
    const mp4 = info.outputPath('offline-bilingual.mp4');
    await (await download).saveAs(mp4);
    await expect(page.getByTestId('export-outcome')).toHaveAttribute('data-status', 'done');
    await page.keyboard.press('Escape');
    const probe = ffprobe(mp4);
    expect(probe.streams.some((st) => st.codec_name === 'h264')).toBe(true);
    expect(probe.streams.some((st) => st.codec_name === 'aac')).toBe(true);
    ffmpegDecodes(mp4);
  } finally {
    await context.setOffline(false);
  }
  // F: nothing but this origin was ever requested, and nothing was sent in a request body.
  const external = requests.filter((r) => !r.url().startsWith(ORIGIN) && !/^(blob|data):/.test(r.url()));
  expect(external.map((r) => r.url())).toEqual([]);
  expect(blocked).toEqual([]);
  expect(requests.filter((r) => r.method() !== 'GET').map((r) => `${r.method()} ${r.url()}`)).toEqual([]);
  expect(requests.some((r) => /huggingface|hf\.co|jsdelivr|unpkg/.test(r.url()))).toBe(false);
});
