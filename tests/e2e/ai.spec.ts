// Local AI end to end through the Transcribe and Translate tabs (the one-click path is in bilingual.spec.ts and
// whisper.spec.ts). Everything comes from this site: the recommended bundle (Whisper small FP16 + SMaLL-100) is
// installed with one click; the legacy models (Whisper tiny/base/small, OPUS-MT) are local-import only and
// never contact Hugging Face. Also covers the CPU-only Whisper path (no GPU involved) and FR→EN translation.
import { expect, test } from '@playwright/test';
import { importFiles, openApp, state, watchNetwork } from './helpers';

test.skip(!!process.env.E2E_NO_MODELS, 'E2E_NO_MODELS is set (skips the 739 MB recommended bundle)');
test.setTimeout(15 * 60_000);

test('legacy models are import-only and nothing contacts Hugging Face', async ({ page }) => {
  const net = watchNetwork(page);
  await openApp(page);
  await page.getByTestId('menu-ai').click();
  await page.getByTestId('menu-ai-open').click();
  await page.getByTestId('ai-tab-models').click();
  const legacy = page.getByTestId('legacy-models');
  await expect(legacy).toBeVisible();
  await expect(legacy).toContainText('Local import only');
  await expect(legacy.getByTestId('model-download')).toHaveCount(0);
  expect(await legacy.getByTestId('legacy-import').count()).toBeGreaterThan(0);
  for (const tab of ['transcribe', 'translate', 'bilingual', 'models']) await page.getByTestId(`ai-tab-${tab}`).click();
  expect(net.external.map((r) => r.url())).toEqual([]);
  expect(net.all.some((r) => /huggingface|hf\.co|jsdelivr|unpkg/.test(r.url()))).toBe(false);
});

test('Whisper small on the CPU only, then SMaLL-100 FR→EN, from the Transcribe and Translate tabs', async ({ page }) => {
  const net = watchNetwork(page);
  await openApp(page);
  await importFiles(page, 'speech-fr.mp4');
  await page.getByTestId('menu-ai').click();
  await page.getByTestId('menu-ai-open').click();
  await page.getByTestId('ai-tab-models').click();
  await page.getByTestId('bundle-download').click();
  await page.getByTestId('bundle-consent-accept').click();
  await expect(page.getByTestId('bundle-ready')).toBeVisible({ timeout: 10 * 60_000 });

  await page.getByTestId('ai-tab-transcribe').click();
  await page.getByTestId('ai-asr').selectOption('whisper-small-webgpu-fp16|wasm');
  await page.getByTestId('ai-language').selectOption('fr');
  await page.getByTestId('ai-transcribe').click();
  await expect.poll(async () => (await state(page)).project.cues.filter((c) => c.language === 'fr').length, { timeout: 5 * 60_000 }).toBeGreaterThan(0);
  await expect(page.getByTestId(/^toast-/).last()).toContainText('CPU (WebAssembly)');
  const fr = (await state(page)).project.cues.filter((c) => c.language === 'fr');
  const text = fr.map((c) => c.text).join(' ').toLowerCase();
  console.log('transcript (CPU):', text);
  expect(text).toMatch(/paris/);
  for (const c of fr) { expect(c.end).toBeGreaterThan(c.start); expect(c.end).toBeLessThanOrEqual(8200); }

  if (!(await page.getByTestId('ai-dialog').isVisible())) {
    await page.getByTestId('menu-ai').click();
    await page.getByTestId('menu-ai-open').click();
  }
  await page.getByTestId('ai-tab-translate').click();
  await page.getByTestId('ai-from').selectOption('fr');
  await page.getByTestId('ai-to').selectOption('en');
  await page.getByTestId('ai-translate').click();
  await expect.poll(async () => (await state(page)).project.cues.filter((c) => c.language === 'en').length, { timeout: 5 * 60_000 }).toBe(fr.length);
  const en = (await state(page)).project.cues.filter((c) => c.language === 'en');
  console.log('translation:', en.map((c) => c.text).join(' '));
  expect(en.map((c) => c.text).join(' ').toLowerCase()).toMatch(/paris/);
  for (const c of en) {
    const src = fr.find((f) => f.id === (c as { sourceID?: string }).sourceID)!;
    expect(src).toBeTruthy();
    expect([c.start, c.end]).toEqual([src.start, src.end]);
  }
  // No request ever left this origin.
  expect(net.external.map((r) => r.url())).toEqual([]);
});
