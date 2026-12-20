// Privacy: a full editing session sends nothing anywhere. Offline: after one online visit the app shell is
// served by the service worker, and editing + export work with the network disabled.
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { clickTimeline, exportVideo, ffprobe, fixture, importFiles, openApp, state, watchNetwork } from './helpers';

test('privacy: no request leaves the origin and no request carries user content', async ({ page }, info) => {
  const net = watchNetwork(page);
  const bodies: string[] = [];
  page.on('request', (r) => { const b = r.postDataBuffer(); if (b) bodies.push(b.toString('latin1')); });
  await openApp(page);
  await importFiles(page, 'landscape.mp4', 'music-120bpm.m4a');
  await page.getByTestId('file-input').setInputFiles([fixture('french.srt'), fixture('chinese.srt')]);
  await page.locator('[data-testid="media-item"][data-name="music-120bpm.m4a"]').dblclick();
  await clickTimeline(page, 'main', 2000);
  await page.keyboard.press('Space'); await page.waitForTimeout(800); await page.keyboard.press('Space');
  await page.keyboard.press('ControlOrMeta+s');
  await exportVideo(page, info.outputPath('p.mp4'));
  // Settings dialogs (diagnostics probes encoders locally).
  await page.getByTestId('settings').click();
  await page.getByTestId('settings-tab-diagnostics').click();
  await expect(page.getByTestId('diagnostics-panel')).toBeVisible();
  await page.keyboard.press('Escape');
  // Opening the AI dialog must not download anything by itself.
  await page.getByTestId('menu-ai').click();
  await page.getByTestId('menu-ai-open').click();
  await page.getByTestId('ai-tab-models').click();
  await expect(page.getByTestId('model-list')).toBeVisible();
  await page.waitForTimeout(500);

  expect(net.external.map((r) => `${r.method()} ${r.url()}`)).toEqual([]);
  const nonGet = net.all.filter((r) => r.method() !== 'GET' && !r.url().startsWith('blob:') && !r.url().startsWith('data:'));
  expect(nonGet.map((r) => `${r.method()} ${r.url()}`)).toEqual([]);
  const srt = readFileSync(fixture('french.srt'), 'utf8').split('\n')[2];
  for (const b of bodies) expect(b.includes(srt)).toBe(false);
  // Only static app files were requested from the origin.
  const paths = net.all.map((r) => new URL(r.url())).filter((u) => u.protocol.startsWith('http')).map((u) => u.pathname);
  for (const p of paths) expect(p).toMatch(/^\/($|index\.html|assets\/|fonts\/|icons\/|manifest\.webmanifest|sw\.js|ai-runtime\/|models\/(small100-fr-zh-en\/v2|whisper-small\/webgpu-fp16\/v1)\/manifest\.json|src\/|@|node_modules\/|version\.json)/);
});

test('offline: app shell, editing and export work without network after the first visit', async ({ page, context }, info) => {
  test.skip(!!process.env.E2E_BASE_URL?.includes('5173'), 'needs the production build (service worker)');
  await openApp(page);
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await page.reload(); // now controlled by the service worker
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  // Use subtitles once online so the needed font subsets are cached.
  await importFiles(page, 'landscape.mp4');
  await page.getByTestId('file-input').setInputFiles([fixture('french.srt')]);
  await exportVideo(page, info.outputPath('online.mp4'));
  await page.keyboard.press('ControlOrMeta+s');
  await expect(page.getByTestId('toast-success').last()).toContainText('saved');

  await context.setOffline(true);
  await page.reload();
  await expect(page.getByTestId('app')).toBeVisible();
  await expect(page.getByTestId('status-bar')).toContainText('Offline');
  await expect.poll(async () => (await state(page)).project.cues.length).toBeGreaterThan(0);
  await page.getByTestId('file-input').setInputFiles([fixture('landscape.mp4')]);
  await expect(page.locator('[data-testid="media-item"][data-name="landscape.mp4"]')).toHaveAttribute('data-status', 'ready');
  const out = await exportVideo(page, info.outputPath('offline.mp4'));
  const probe = ffprobe(out);
  expect(probe.streams.some((s) => s.codec_name === 'h264')).toBe(true);
  expect(probe.streams.some((s) => s.codec_name === 'aac')).toBe(true);
  await context.setOffline(false);
});
