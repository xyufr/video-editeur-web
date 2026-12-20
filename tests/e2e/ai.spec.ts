// Local AI end-to-end (opt-in: E2E_AI=1). Downloads Whisper tiny (~41 MB) and OPUS-MT fr→en (~114 MB) from
// Hugging Face after the consent dialog, transcribes synthetic French speech and translates it, all in the
// browser. Verifies that the only cross-origin requests are GETs of the pinned model files.
import { expect, test } from '@playwright/test';
import { importFiles, openApp, state, watchNetwork } from './helpers';

test.skip(!process.env.E2E_AI, 'set E2E_AI=1 to run the local AI test (downloads ~155 MB of model files)');
test.setTimeout(15 * 60_000);

test('Whisper transcription and OPUS-MT translation run locally', async ({ page }) => {
  const net = watchNetwork(page);
  await openApp(page);
  await importFiles(page, 'speech-fr.mp4');
  await page.getByTestId('menu-ai').click();
  await page.getByTestId('menu-ai-open').click();
  await page.getByTestId('ai-tab-models').click();

  const download = async (row: string) => {
    await page.getByTestId(row).getByTestId('model-download').click();
    await expect(page.getByTestId('model-consent')).toContainText('huggingface.co');
    await page.getByTestId('model-consent-accept').click();
    await expect(page.getByTestId(row).getByTestId('model-ready')).toBeVisible({ timeout: 10 * 60_000 });
  };
  await download('model-whisper-tiny-wasm');
  await download('model-opus-mt-fr-en-wasm');

  await page.getByTestId('ai-tab-transcribe').click();
  await page.getByTestId('ai-language').selectOption('auto');
  await page.getByTestId('ai-transcribe').click();
  await expect.poll(async () => (await state(page)).project.cues.filter((c) => c.language === 'fr').length, { timeout: 5 * 60_000 }).toBeGreaterThan(0);
  const fr = (await state(page)).project.cues.filter((c) => c.language === 'fr');
  const text = fr.map((c) => c.text).join(' ').toLowerCase();
  console.log('transcript:', text);
  expect(text).toMatch(/paris/);
  for (const c of fr) { expect(c.end).toBeGreaterThan(c.start); expect(c.end).toBeLessThanOrEqual(8200); }

  await page.getByTestId('ai-tab-translate').click();
  await page.getByTestId('ai-from').selectOption('fr');
  await page.getByTestId('ai-to').selectOption('en');
  await page.getByTestId('ai-translate').click();
  await expect.poll(async () => (await state(page)).project.cues.filter((c) => c.language === 'en').length, { timeout: 5 * 60_000 }).toBe(fr.length);
  const en = (await state(page)).project.cues.filter((c) => c.language === 'en');
  console.log('translation:', en.map((c) => c.text).join(' '));
  expect(en.map((c) => c.text).join(' ').toLowerCase()).toMatch(/paris/);
  // Timing and links are preserved.
  for (const c of en) {
    const src = fr.find((f) => f.id === (c as { sourceID?: string }).sourceID)!;
    expect(src).toBeTruthy();
    expect([c.start, c.end]).toEqual([src.start, src.end]);
  }
  // Network: only GETs of model files on huggingface.co / its CDN.
  for (const r of net.external) {
    expect(r.method()).toBe('GET');
    expect(new URL(r.url()).hostname).toMatch(/(^|\.)huggingface\.co$|(^|\.)hf\.co$/);
    expect(r.postData()).toBeNull();
  }
});
