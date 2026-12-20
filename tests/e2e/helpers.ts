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
    if (!['localhost', '127.0.0.1', new URL(process.env.E2E_BASE_URL ?? 'http://localhost').hostname].includes(url.hostname) && !url.protocol.startsWith('blob') && !url.protocol.startsWith('data')) external.push(r);
  });
  return { external, all };
}

export async function openApp(page: Page) {
  await page.goto('/');
  await expect(page.getByTestId('app')).toBeVisible();
  // Start from a clean state.
  await page.evaluate(async () => {
    localStorage.setItem('vew.prefs.v1', JSON.stringify({ lang: 'en' }));
    localStorage.setItem('vew.test', '1');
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

// ---------------------------------------------------------------- editor state & timeline geometry

export interface EditorSnapshot {
  project: { duration: number; cues: { id: string; language: string; start: number; end: number; text: string; trackID?: string }[]; videoClips?: { id: string; path: string; sourceStart: number; sourceEnd: number; speed?: number; effects: Record<string, number>; look?: { path?: string; builtIn?: string; intensity: number } }[]; backgroundMusic?: { id: string; path: string; start: number; volume: number }[]; frenchStyle: { size: number } };
  media: { name: string; status: string; path: string }[];
  selection: { kind: string; ids: string[] };
  playhead: number;
  projectName: string;
}

export async function state(page: Page): Promise<EditorSnapshot> {
  return page.evaluate(() => {
    const s = (window as unknown as { __vew: { state: () => EditorSnapshot & { media: { file?: unknown }[] } } }).__vew.state();
    return JSON.parse(JSON.stringify({ project: s.project, media: s.media.map((m) => ({ ...m, file: undefined, handle: undefined })), selection: s.selection, playhead: s.playhead, projectName: s.projectName }));
  });
}

/** Screen point on the timeline for a row (data-testid track-<key>) at timeline time `ms`. */
export async function timelinePoint(page: Page, rowKey: string, ms: number): Promise<{ x: number; y: number }> {
  const canvas = page.getByTestId('timeline-canvas');
  const box = (await canvas.boundingBox())!;
  const pxPerMs = Number(await canvas.getAttribute('data-px-per-ms'));
  const scroll = Number(await canvas.getAttribute('data-scroll-ms'));
  const row = (await page.getByTestId(`track-${rowKey}`).boundingBox())!;
  return { x: box.x + (ms - scroll) * pxPerMs, y: row.y + row.height / 2 };
}

export async function clickTimeline(page: Page, rowKey: string, ms: number, modifiers: ('Shift' | 'Meta' | 'Control')[] = []) {
  const p = await timelinePoint(page, rowKey, ms);
  await page.mouse.move(p.x, p.y);
  for (const m of modifiers) await page.keyboard.down(m);
  await page.mouse.down(); await page.mouse.up();
  for (const m of modifiers) await page.keyboard.up(m);
}

export async function dragTimeline(page: Page, rowKey: string, fromMs: number, toMs: number, toRowKey = rowKey) {
  const a = await timelinePoint(page, rowKey, fromMs);
  const b = await timelinePoint(page, toRowKey, toMs);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(a.x + ((b.x - a.x) * i) / 10, a.y + ((b.y - a.y) * i) / 10);
  await page.mouse.up();
}

export async function seekRuler(page: Page, ms: number) {
  const canvas = page.getByTestId('timeline-canvas');
  const box = (await canvas.boundingBox())!;
  const pxPerMs = Number(await canvas.getAttribute('data-px-per-ms'));
  const scroll = Number(await canvas.getAttribute('data-scroll-ms'));
  await page.mouse.click(box.x + (ms - scroll) * pxPerMs, box.y + 12);
}

/** Opens the export dialog, applies options and returns the saved output path. */
export async function exportVideo(page: Page, outPath: string, options: { format?: string; resolution?: string; audio?: boolean; burn?: boolean } = {}) {
  await page.getByTestId('export-open').click();
  await expect(page.getByTestId('export-dialog')).toBeVisible();
  if (options.format) await page.getByTestId('export-format').selectOption(options.format);
  if (options.resolution) await page.getByTestId('export-resolution').selectOption(options.resolution);
  if (options.audio === false) await page.getByTestId('export-audio').uncheck();
  if (options.burn === false) await page.getByTestId('export-burn').uncheck();
  const download = page.waitForEvent('download', { timeout: 110_000 });
  await page.getByTestId('export-start').click();
  await (await download).saveAs(outPath);
  await expect(page.getByTestId('export-outcome')).toHaveAttribute('data-status', 'done');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('export-dialog')).toBeHidden();
  return outPath;
}
