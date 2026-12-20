// Scenario C (opt-in: E2E_AI=1): a French video → Whisper (from Hugging Face, after consent) → French cues →
// SMaLL-100 (from this site) → linked Chinese cues → edit Chinese text → restyle French → save → reopen →
// export MP4 with both languages burned in → SRT export of the Chinese track. Isolated browser context.
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { exportVideo, ffmpegDecodes, ffprobe, importFiles, openApp, state } from './helpers';

test.skip(!process.env.E2E_AI, 'set E2E_AI=1 to run (downloads Whisper from Hugging Face and SMaLL-100 from this site)');
test.setTimeout(20 * 60_000);

test('one-click bilingual subtitles: Whisper + SMaLL-100, editable, exported', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const requests: string[] = [];
  page.on('request', (r) => requests.push(`${r.method()} ${r.url()}`));
  await openApp(page);
  await importFiles(page, 'speech-fr.mp4');
  await page.getByTestId('menu-ai').click();
  await page.getByTestId('menu-ai-open').click();
  await page.getByTestId('ai-tab-models').click();
  const whisper = process.env.E2E_WHISPER ?? 'model-whisper-tiny-wasm';
  await page.getByTestId(whisper).getByTestId('model-download').click();
  await page.getByTestId('model-consent-accept').click();
  await expect(page.getByTestId(whisper).getByTestId('model-ready')).toBeVisible({ timeout: 15 * 60_000 });
  await page.getByTestId('small100-download').click();
  await page.getByTestId('small100-consent-accept').click();
  await expect(page.getByTestId('model-small100')).toHaveAttribute('data-status', 'installed', { timeout: 5 * 60_000 });
  await page.keyboard.press('Escape');

  // The AI menu's one-click action.
  await page.getByTestId('menu-ai').click();
  await page.getByTestId('menu-ai-bilingual').click();
  await expect(page.getByTestId('bilingual-panel')).toBeVisible();
  await expect(page.getByTestId('bi-from')).toHaveValue('fr');
  await expect(page.getByTestId('bi-to')).toHaveValue('zh');
  const t0 = Date.now();
  await page.getByTestId('bi-start').click();
  // The dialog closes once both tracks exist.
  await expect(page.getByTestId('ai-dialog')).toBeHidden({ timeout: 10 * 60_000 });
  console.log(`bilingual pipeline: ${Date.now() - t0} ms`);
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
  // Only Hugging Face (Whisper files) and this origin were contacted, with GETs only.
  for (const r of requests) {
    const [method, url] = r.split(' ');
    const host = new URL(url).hostname;
    if (url.startsWith('blob:') || url.startsWith('data:')) continue;
    expect(method).toBe('GET');
    expect(host === new URL(process.env.E2E_BASE_URL ?? 'http://localhost').hostname || /^(localhost|127\.0\.0\.1)$|(^|\.)huggingface\.co$|(^|\.)hf\.co$/.test(host)).toBe(true);
    if (host === 'huggingface.co') expect(url).toMatch(/onnx-community\/whisper/);
  }
  await page.keyboard.press('Escape');

  // Edit the first Chinese cue and restyle French subtitles.
  await page.evaluate((id) => (window as unknown as { __vew: { state(): { select(s: object): void } } }).__vew.state().select({ kind: 'cue', ids: [id] }), zh[0].id);
  await page.getByTestId('cue-text').fill('大家好（已校对）');
  await page.getByTestId('cue-text').press('ControlOrMeta+Enter');
  await expect.poll(async () => (await state(page)).project.cues.find((c) => c.id === zh[0].id)?.text).toBe('大家好（已校对）');
  await page.evaluate((id) => (window as unknown as { __vew: { state(): { select(s: object): void } } }).__vew.state().select({ kind: 'cue', ids: [id] }), fr[0].id);
  const before = (await state(page)).project.frenchStyle.size;
  const slider = page.getByTestId('style-size');
  await slider.fill('56');
  await slider.blur();
  await expect.poll(async () => (await state(page)).project.frenchStyle.size).toBeLessThan(before);

  // Save, reload, reopen: subtitles survive; the model is not downloaded again.
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+s');
  await expect(page.getByTestId('toast-success').last()).toContainText('saved');
  const parts = requests.filter((r) => /\.part\d+$/.test(r)).length;
  await page.reload();
  await expect.poll(async () => (await state(page)).project.cues.filter((c) => c.language === 'zh').length).toBe(zh.length);
  expect((await state(page)).project.cues.some((c) => c.text === '大家好（已校对）')).toBe(true);
  await importFiles(page, 'speech-fr.mp4'); // relink the media file after the reload
  await page.getByTestId('menu-ai').click();
  await page.getByTestId('menu-ai-open').click();
  await page.getByTestId('ai-tab-models').click();
  await expect(page.getByTestId('model-small100')).toHaveAttribute('data-status', 'installed');
  expect(requests.filter((r) => /\.part\d+$/.test(r)).length).toBe(parts);
  await page.keyboard.press('Escape');

  // Export with both languages burned in, then the Chinese SRT.
  const out = await exportVideo(page, info.outputPath('bilingual.mp4'));
  const probe = ffprobe(out);
  expect(probe.streams.some((st) => st.codec_name === 'h264')).toBe(true);
  expect(probe.streams.some((st) => st.codec_name === 'aac')).toBe(true);
  ffmpegDecodes(out);
  await page.getByTestId('menu-file').click();
  await page.getByText('Export subtitles').hover();
  const download = page.waitForEvent('download');
  await page.getByTestId('export-srt-zh').click();
  const srtPath = info.outputPath('zh.srt');
  await (await download).saveAs(srtPath);
  const srt = readFileSync(srtPath, 'utf8');
  expect(srt).toContain('大家好（已校对）');
  expect(srt).toMatch(/00:00:\d\d,\d{3} --> /);
  console.log(`export ok: ${out}\n${srt.slice(0, 300)}`);
  expect(errors).toEqual([]);
});
