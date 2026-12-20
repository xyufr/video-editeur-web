import { expect, type Page, type Request } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

export const FIXTURES = join(import.meta.dirname, '..', 'fixtures', 'generated');
export const fixture = (name: string) => join(FIXTURES, name);

/** Records every request leaving the origin; tests assert none carries user content. */
export function watchNetwork(page: Page) {
  const external: Request[] = [];
  const all: Request[] = [];
  page.on('request', (r) => {
    all.push(r);
    const url = new URL(r.url());
    if (!['localhost', '127.0.0.1'].includes(url.hostname) && !url.protocol.startsWith('blob') && !url.protocol.startsWith('data')) external.push(r);
  });
  return { external, all };
}

export async function openApp(page: Page) {
  await page.goto('/');
  await expect(page.getByTestId('app')).toBeVisible();
  // Start from a clean state.
  await page.evaluate(async () => {
    localStorage.setItem('vew.prefs.v1', JSON.stringify({ lang: 'en' }));
    const dbs = await indexedDB.databases?.() ?? [];
    for (const d of dbs) if (d.name) indexedDB.deleteDatabase(d.name);
  });
  await page.reload();
  await expect(page.getByTestId('app')).toBeVisible();
}

export async function importFiles(page: Page, ...names: string[]) {
  await page.getByTestId('file-input').setInputFiles(names.map(fixture));
  for (const n of names) if (!/\.(srt|vtt|cube)$/.test(n)) await expect(page.locator(`[data-testid="media-item"][data-name="${n}"]`)).toHaveAttribute('data-status', /ready|error/, { timeout: 30_000 });
}

export function ffprobe(file: string): { streams: Record<string, unknown>[]; format: Record<string, unknown> } {
  return JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file], { encoding: 'utf8' }));
}

/** Decodes a whole file with ffmpeg; throws on decode errors. */
export function ffmpegDecodes(file: string) {
  execFileSync('ffmpeg', ['-v', 'error', '-xerror', '-i', file, '-f', 'null', '-'], { encoding: 'utf8' });
}

/** Mean luma/RGB of a frame at time t (seconds), via ffmpeg. */
export function frameStats(file: string, t: number): { r: number; g: number; b: number } {
  const buf = execFileSync('ffmpeg', ['-v', 'error', '-ss', String(t), '-i', file, '-frames:v', '1', '-vf', 'scale=16:9', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 20 });
  let r = 0, g = 0, b = 0;
  for (let i = 0; i < buf.length; i += 3) { r += buf[i]; g += buf[i + 1]; b += buf[i + 2]; }
  const n = buf.length / 3;
  return { r: r / n, g: g / n, b: b / n };
}
