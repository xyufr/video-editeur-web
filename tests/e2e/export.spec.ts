import { execFileSync } from 'node:child_process';
import { expect, test } from '@playwright/test';
import { ffmpegDecodes, ffprobe, importFiles, openApp, watchNetwork } from './helpers';

test('landscape import, bilingual subtitles, MP4 H.264+AAC export validated by ffprobe', async ({ page }, info) => {
  const net = watchNetwork(page);
  await openApp(page);
  await importFiles(page, 'landscape.mp4');
  await expect(page.getByTestId('timeline-duration')).toHaveText(/0:06/);
  await page.getByTestId('file-input').setInputFiles([`${(await import('./helpers')).FIXTURES}/french.srt`]);
  await page.getByTestId('file-input').setInputFiles([`${(await import('./helpers')).FIXTURES}/chinese.srt`]);
  await expect(page.getByTestId('status-bar')).toContainText(/[1-9]\d* subtitles/);

  await page.getByTestId('export-open').click();
  await expect(page.getByTestId('export-dialog')).toBeVisible();
  const download = page.waitForEvent('download', { timeout: 110_000 });
  await page.getByTestId('export-start').click();
  const d = await download;
  const out = info.outputPath('export.mp4');
  await d.saveAs(out);
  await expect(page.getByTestId('export-outcome')).toHaveAttribute('data-status', 'done');

  const probe = ffprobe(out);
  const video = probe.streams.find((s) => s.codec_type === 'video')!;
  const audio = probe.streams.find((s) => s.codec_type === 'audio');
  expect(video.codec_name).toBe('h264');
  expect(video.width).toBe(1280);
  expect(video.height).toBe(720);
  expect(audio?.codec_name).toBe('aac');
  expect(Number(probe.format.duration)).toBeGreaterThan(5.8);
  expect(Number(probe.format.duration)).toBeLessThan(6.3);
  expect(String(probe.format.format_name)).toContain('mp4');
  ffmpegDecodes(out);
  if (process.env.E2E_FRAMES) execFileSync('ffmpeg', ['-v', 'error', '-y', '-ss', '1.5', '-i', out, '-frames:v', '1', `${process.env.E2E_FRAMES}/export-1.5s.png`]);
  expect(net.external.map((r) => r.url())).toEqual([]);
});
