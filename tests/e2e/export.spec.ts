// Export scenarios. Every output is inspected with ffprobe/ffmpeg, not just "a file was downloaded".
import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { clickTimeline, exportVideo, ffmpegDecodes, ffprobe, fixture, frameStats, importFiles, openApp, state, watchNetwork } from './helpers';

const FRAMES = process.env.E2E_FRAMES;
const snapshot = (file: string, t: number, name: string) => { if (FRAMES) execFileSync('ffmpeg', ['-v', 'error', '-y', '-ss', String(t), '-i', file, '-frames:v', '1', `${FRAMES}/${name}.png`]); };
const streams = (file: string) => {
  const p = ffprobe(file);
  return { probe: p, video: p.streams.find((s) => s.codec_type === 'video')!, audio: p.streams.find((s) => s.codec_type === 'audio') };
};

test('landscape import, bilingual subtitles, MP4 H.264+AAC with audio', async ({ page }, info) => {
  const net = watchNetwork(page);
  await openApp(page);
  await importFiles(page, 'landscape.mp4');
  await expect(page.getByTestId('timeline-duration')).toHaveText(/0:06/);
  await page.getByTestId('file-input').setInputFiles([fixture('french.srt'), fixture('chinese.srt')]);
  await expect(page.getByTestId('status-bar')).toContainText(/[1-9]\d* subtitles/);
  const s = await state(page);
  expect(new Set(s.project.cues.map((c) => c.language))).toEqual(new Set(['fr', 'zh']));

  const out = await exportVideo(page, info.outputPath('export.mp4'));
  const { probe, video, audio } = streams(out);
  expect(video.codec_name).toBe('h264');
  expect([video.width, video.height]).toEqual([1280, 720]);
  expect(audio?.codec_name).toBe('aac');
  expect(Number(audio?.channels)).toBe(2);
  expect(Number(probe.format.duration)).toBeGreaterThan(5.8);
  expect(Number(probe.format.duration)).toBeLessThan(6.3);
  expect(String(probe.format.format_name)).toContain('mp4');
  expect(Number(video.nb_frames)).toBe(180);
  ffmpegDecodes(out);
  // Audio is really there (440 Hz tone in the source): mean volume well above silence.
  const stderr = execFileSync('sh', ['-c', `ffmpeg -hide_banner -i "${out}" -af volumedetect -f null - 2>&1`], { encoding: 'utf8' });
  const mean = Number(/mean_volume: (-?[\d.]+) dB/.exec(stderr)?.[1]);
  expect(mean).toBeGreaterThan(-40);
  snapshot(out, 1.5, 'export-bilingual');
  expect(net.external.map((r) => r.url())).toEqual([]);
});

test('WebM VP9 + Opus export is a real WebM', async ({ page }, info) => {
  await openApp(page);
  await importFiles(page, 'landscape.mp4');
  const out = await exportVideo(page, info.outputPath('export.webm'), { format: 'webm-vp9', resolution: '720' });
  const { probe, video, audio } = streams(out);
  expect(String(probe.format.format_name)).toContain('webm');
  expect(video.codec_name).toBe('vp9');
  expect(audio?.codec_name).toBe('opus');
  ffmpegDecodes(out);
});

test('portrait video with rotation metadata exports upright 9:16', async ({ page }, info) => {
  await openApp(page);
  await importFiles(page, 'portrait-rotated.mp4');
  const out = await exportVideo(page, info.outputPath('portrait.mp4'));
  const { video } = streams(out);
  expect(Number(video.height)).toBeGreaterThan(Number(video.width));
  expect(Number(video.width) / Number(video.height)).toBeCloseTo(9 / 16, 2);
  snapshot(out, 1, 'export-portrait');
});

test('color grading: saturation 0 produces a grayscale export', async ({ page }, info) => {
  await openApp(page);
  await importFiles(page, 'landscape.mp4');
  await clickTimeline(page, 'main', 2000);
  const slider = page.getByTestId('fx-saturation');
  await slider.fill('0');
  await slider.blur();
  await expect.poll(async () => (await state(page)).project.videoClips?.[0].effects.saturation).toBe(0);
  const out = await exportVideo(page, info.outputPath('gray.mp4'), { audio: false });
  const c = frameStats(out, 2);
  expect(Math.abs(c.r - c.g)).toBeLessThan(6);
  expect(Math.abs(c.g - c.b)).toBeLessThan(6);
  expect(streams(out).audio).toBeUndefined();
});

test('.cube LUT applies (inverting LUT inverts the picture)', async ({ page }, info) => {
  await openApp(page);
  await importFiles(page, 'landscape.mp4');
  const plain = await exportVideo(page, info.outputPath('plain.mp4'), { audio: false });
  await page.getByTestId('file-input').setInputFiles([fixture('invert.cube')]);
  await expect(page.locator('[data-testid="media-item"][data-name="invert.cube"]')).toHaveAttribute('data-status', 'ready');
  await clickTimeline(page, 'main', 2000);
  await page.getByTestId('clip-look').selectOption({ label: 'invert.cube' });
  await expect.poll(async () => (await state(page)).project.videoClips?.[0].look?.path).toContain('invert.cube');
  const inverted = await exportVideo(page, info.outputPath('inverted.mp4'), { audio: false });
  const a = frameStats(plain, 2), b = frameStats(inverted, 2);
  expect(a.r + b.r).toBeGreaterThan(230); expect(a.r + b.r).toBeLessThan(280);
  expect(a.g + b.g).toBeGreaterThan(230); expect(a.g + b.g).toBeLessThan(280);
  snapshot(inverted, 2, 'export-lut-invert');
});

test('constant speed 2× halves the duration (audio kept)', async ({ page }, info) => {
  await openApp(page);
  await importFiles(page, 'landscape.mp4');
  await clickTimeline(page, 'main', 2000);
  const slider = page.getByTestId('clip-speed');
  await slider.fill('2');
  await slider.blur();
  await expect(page.getByTestId('timeline-duration')).toHaveText(/0:03/);
  const out = await exportVideo(page, info.outputPath('fast.mp4'));
  const { probe, audio } = streams(out);
  expect(Number(probe.format.duration)).toBeGreaterThan(2.9);
  expect(Number(probe.format.duration)).toBeLessThan(3.2);
  expect(audio?.codec_name).toBe('aac');
});

test('export can be cancelled and the app stays usable', async ({ page }) => {
  await openApp(page);
  await importFiles(page, 'landscape.mp4');
  await clickTimeline(page, 'main', 2000);
  for (let i = 0; i < 6; i++) await page.keyboard.press('ControlOrMeta+d');
  await expect.poll(async () => (await state(page)).project.videoClips?.length).toBe(7);
  await page.getByTestId('export-open').click();
  await page.getByTestId('export-resolution').selectOption('2160');
  await page.getByTestId('export-start').click();
  await expect(page.getByTestId('export-progress')).toBeVisible();
  await page.getByTestId('export-cancel').click();
  await expect(page.getByTestId('export-outcome')).toHaveAttribute('data-status', 'cancelled');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Space');
  await page.waitForTimeout(500);
  await page.keyboard.press('Space');
  expect((await state(page)).playhead).toBeGreaterThan(0);
});
