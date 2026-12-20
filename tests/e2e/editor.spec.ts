// Editing scenarios driven through the real UI (timeline canvas, inspector, menus, shortcuts).
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { clickTimeline, dragTimeline, fixture, importFiles, openApp, seekRuler, state } from './helpers';

test('multiple clips: double-click adds media to the main track in order', async ({ page }) => {
  await openApp(page);
  await importFiles(page, 'landscape.mp4', 'clip.webm', 'still.png');
  // Files imported together onto an empty timeline are placed in order.
  let s = await state(page);
  expect(s.project.videoClips?.map((c) => c.path.split('/').pop())).toEqual(['landscape.mp4', 'clip.webm', 'still.png']);
  expect(s.project.duration).toBeGreaterThan(6000 + 3000 + 4900);
  // Double-click appends another copy.
  await page.locator('[data-testid="media-item"][data-name="clip.webm"]').dblclick();
  s = await state(page);
  expect(s.project.videoClips?.map((c) => c.path.split('/').pop())).toEqual(['landscape.mp4', 'clip.webm', 'still.png', 'clip.webm']);
  await expect(page.locator('[data-testid="media-item"][data-name="landscape.mp4"]')).toContainText('1');
});

test('split at playhead, undo and redo', async ({ page }) => {
  await openApp(page);
  await importFiles(page, 'landscape.mp4');
  await seekRuler(page, 2500);
  await clickTimeline(page, 'main', 1000);
  await page.keyboard.press('s');
  let s = await state(page);
  expect(s.project.videoClips?.length).toBe(2);
  const [a, b] = s.project.videoClips!;
  expect(Math.abs(a.sourceEnd - 2500)).toBeLessThan(60);
  expect(b.sourceStart).toBe(a.sourceEnd);
  await page.keyboard.press('ControlOrMeta+z');
  expect((await state(page)).project.videoClips?.length).toBe(1);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  s = await state(page);
  expect(s.project.videoClips?.length).toBe(2);
});

test('play resumes from the playhead after a pause and a seek', async ({ page }) => {
  await openApp(page);
  await importFiles(page, 'landscape.mp4');
  const play = page.getByTestId('play');
  await play.click();
  await page.waitForTimeout(1200);
  await play.click(); // pause
  await page.waitForTimeout(1500); // the audio clock keeps running while paused
  await seekRuler(page, 4000);
  const from = (await state(page)).playhead;
  await play.click();
  await page.waitForTimeout(600);
  const now = (await state(page)).playhead;
  await play.click();
  // Regression: playback restarted from the previous session's clock instead of the seek point.
  expect(now).toBeGreaterThan(from);
  expect(now).toBeLessThan(from + 1500);
});

test('appearance: light, sunny and dark themes apply at once and persist', async ({ page }) => {
  await openApp(page);
  await importFiles(page, 'landscape.mp4');
  const html = page.locator('html');
  await expect(html).toHaveAttribute('data-theme', 'dark');
  // Colour of the timeline canvas in an empty area below the tracks (drawn in JS from the theme variables).
  const canvasPixel = () => page.getByTestId('timeline-canvas').evaluate((c: HTMLCanvasElement) => [...c.getContext('2d')!.getImageData(c.width - 4, c.height - 4, 1, 1).data].slice(0, 3));
  const brightness = async () => (await canvasPixel()).reduce((a, b) => a + b, 0) / 3;
  expect(await brightness()).toBeLessThan(60);
  await page.getByRole('button', { name: 'Settings, storage and privacy' }).click();
  for (const theme of ['sunny', 'light'] as const) {
    await page.getByTestId('settings-theme').selectOption(theme);
    await expect(html).toHaveAttribute('data-theme', theme);
    await expect.poll(brightness).toBeGreaterThan(180);
  }
  const [r, , b] = await canvasPixel();
  expect(b).toBeGreaterThanOrEqual(r - 10); // light is neutral, not the warm sunny cream
  await page.keyboard.press('Escape');
  await page.reload();
  await expect(html).toHaveAttribute('data-theme', 'light');
  await page.getByRole('button', { name: 'Settings, storage and privacy' }).click();
  await page.getByTestId('settings-theme').selectOption('dark');
  await expect.poll(brightness).toBeLessThan(60);
});

test('drag media onto the timeline: drop zone creates a video track, main track appends', async ({ page }) => {
  await openApp(page);
  await importFiles(page, 'landscape.mp4', 'clip.webm');
  // Importing onto an empty timeline puts both on the main track.
  let s = await state(page);
  expect(s.project.videoClips?.length).toBe(2);
  const media = page.locator('[data-testid="media-item"][data-name="clip.webm"]');
  const canvas = page.getByTestId('timeline-canvas');
  const at = async (rowKey: string, ms: number) => {
    const box = (await canvas.boundingBox())!;
    const row = (await page.getByTestId(`track-${rowKey}`).boundingBox())!;
    const pxPerMs = Number(await canvas.getAttribute('data-px-per-ms'));
    const scroll = Number(await canvas.getAttribute('data-scroll-ms'));
    return { x: (ms - scroll) * pxPerMs, y: row.y + row.height / 2 - box.y };
  };
  // Drop zone → new video track starting where the media is dropped.
  await media.dragTo(canvas, { targetPosition: await at('drop', 2000) });
  s = await state(page);
  const layers = (s.project as { videoLayers?: { start: number; clip: { path: string } }[] }).videoLayers ?? [];
  expect(layers.length).toBe(1);
  expect(layers[0].clip.path).toMatch(/clip\.webm$/);
  expect(Math.abs(layers[0].start - 2000)).toBeLessThan(150);
  await expect(page.getByTestId('track-drop')).toBeAttached();
  // Main track → appended to it.
  await media.dragTo(canvas, { targetPosition: await at('main', 1000) });
  s = await state(page);
  expect(s.project.videoClips?.map((c) => c.path.split('/').pop())).toEqual(['landscape.mp4', 'clip.webm', 'clip.webm']);
});

test('trim the end of a clip by dragging its edge', async ({ page }) => {
  await openApp(page);
  await importFiles(page, 'landscape.mp4');
  await clickTimeline(page, 'main', 3000);
  await dragTimeline(page, 'main', 5995, 4000);
  const s = await state(page);
  expect(s.project.duration).toBeGreaterThan(3800);
  expect(s.project.duration).toBeLessThan(4200);
  expect(s.project.videoClips?.[0].sourceEnd).toBe(s.project.duration);
});

test('reorder clips by dragging on the main track', async ({ page }) => {
  await openApp(page);
  await importFiles(page, 'landscape.mp4', 'clip.webm');
  const before = (await state(page)).project.videoClips!.map((c) => c.path.split('/').pop());
  expect(before).toEqual(['landscape.mp4', 'clip.webm']);
  const total = (await state(page)).project.duration;
  await clickTimeline(page, 'main', 3000);
  await dragTimeline(page, 'main', 3000, total - 200);
  const after = (await state(page)).project.videoClips!.map((c) => c.path.split('/').pop());
  expect(after).toEqual(['clip.webm', 'landscape.mp4']);
});

test('after a split, a main-track clip can be dragged along the track and to another track', async ({ page }) => {
  await openApp(page);
  await importFiles(page, 'landscape.mp4');
  await seekRuler(page, 3000);
  await clickTimeline(page, 'main', 1000);
  await page.keyboard.press('s');
  let s = await state(page);
  expect(s.project.videoClips?.length).toBe(2);
  const total = s.project.duration;
  // Along the main track: the second piece moves right by 1 s and leaves a gap.
  await dragTimeline(page, 'main', 4500, 5500);
  s = await state(page);
  expect(s.project.videoClips?.length).toBe(2);
  expect(Math.abs(s.project.duration - (total + 1000))).toBeLessThan(150);
  // Down onto the drop zone: it becomes a new video track at the same time.
  await dragTimeline(page, 'main', 5500, 5500, 'drop');
  s = await state(page);
  const layers = (s.project as { videoLayers?: { start: number }[] }).videoLayers ?? [];
  expect(s.project.videoClips?.length).toBe(1);
  expect(layers.length).toBe(1);
  expect(Math.abs(layers[0].start - 4000)).toBeLessThan(150);
  // Undo puts it back on the main track.
  await page.keyboard.press('ControlOrMeta+z');
  expect((await state(page)).project.videoClips?.length).toBe(2);
});

test('music: added on its own lane, beat detection finds ~120 BPM', async ({ page }) => {
  await openApp(page);
  await importFiles(page, 'landscape.mp4', 'music-120bpm.m4a');
  await page.locator('[data-testid="media-item"][data-name="music-120bpm.m4a"]').dblclick();
  const s = await state(page);
  expect(s.project.backgroundMusic?.length).toBe(1);
  await clickTimeline(page, 'm:0', 1000);
  expect((await state(page)).selection.kind).toBe('music');
  await page.getByTestId('detect-beats').click();
  await expect(page.getByTestId('bpm')).toContainText(/BPM/, { timeout: 30_000 });
  const bpm = Number((await page.getByTestId('bpm').textContent())!.match(/(\d+(?:\.\d+)?)\s*BPM/)![1]);
  expect(bpm).toBeGreaterThan(115);
  expect(bpm).toBeLessThan(125);
  // Peak normalization: the click track peaks at ≈0.79, so −1 dBFS needs ≈112 %; music volume is capped at 100 %
  // (native format range), so it goes from the 30 % default to 100 %.
  expect((await state(page)).project.backgroundMusic![0].volume).toBeCloseTo(0.3);
  await page.getByTestId('normalize').click();
  await expect.poll(async () => (await state(page)).project.backgroundMusic![0].volume).toBe(1);
});

test('subtitle styles: size and position update the project and the preview box', async ({ page }) => {
  await openApp(page);
  await importFiles(page, 'landscape.mp4');
  await page.getByTestId('file-input').setInputFiles([fixture('french.srt')]);
  await seekRuler(page, 1000);
  const box = page.getByTestId('subtitle-box').first();
  await expect(box).toBeVisible();
  const h0 = (await box.boundingBox())!.height;
  await box.click();
  expect((await state(page)).selection.kind).toBe('cue');
  const size = page.getByTestId('style-size');
  await size.fill('90');
  await size.blur();
  await expect.poll(async () => (await state(page)).project.frenchStyle.size).toBe(90);
  await expect.poll(async () => (await box.boundingBox())!.height).toBeGreaterThan(h0 * 1.15);
  await page.getByTestId('style-effect').selectOption('typewriter');
  await expect.poll(async () => (await state(page)).project.frenchStyle).toMatchObject({ effect: 'typewriter' });
});

test('SRT/VTT import and SRT export round-trip', async ({ page }, info) => {
  await openApp(page);
  await importFiles(page, 'landscape.mp4');
  await page.getByTestId('file-input').setInputFiles([fixture('french.srt'), fixture('english.vtt')]);
  await expect.poll(async () => (await state(page)).project.cues.filter((c) => c.language === 'en').length).toBeGreaterThan(0);
  await page.getByTestId('menu-file').click();
  await page.getByText('Export subtitles').hover();
  const download = page.waitForEvent('download');
  await page.getByTestId('export-srt-fr').click();
  const path = info.outputPath('fr.srt');
  await (await download).saveAs(path);
  const norm = (s: string) => s.replace(/\r/g, '').trim();
  expect(norm(readFileSync(path, 'utf8'))).toBe(norm(readFileSync(fixture('french.srt'), 'utf8')));
});

test('subtitle editing: text, split, merge, offset and search/replace', async ({ page }) => {
  await openApp(page);
  await importFiles(page, 'landscape.mp4');
  await page.getByTestId('file-input').setInputFiles([fixture('french.srt')]);
  await clickTimeline(page, 'l:fr', 1000);
  const text = page.getByTestId('cue-text');
  await text.fill('Salut <b>tout</b> le monde');
  await text.press('ControlOrMeta+Enter');
  let cue = (await state(page)).project.cues.find((c) => c.start === 500)!;
  expect(cue.text).toBe('Salut <b>tout</b> le monde');
  // Untrusted text is rendered as text, never as HTML.
  expect(await page.locator('b', { hasText: 'tout' }).count()).toBe(0);
  // Typing in the text field never triggers editor shortcuts.
  await text.focus();
  await page.keyboard.press('s');
  await page.keyboard.press('Backspace');
  expect((await state(page)).project.cues.length).toBeGreaterThan(1);
  await page.getByTestId('timeline-canvas').click({ position: { x: 5, y: 5 } });
  // Split with the playhead inside the cue.
  await seekRuler(page, 1200);
  await clickTimeline(page, 'l:fr', 1000);
  await page.keyboard.press('s');
  const fr = () => state(page).then((s) => s.project.cues.filter((c) => c.language === 'fr').sort((a, b) => a.start - b.start));
  expect((await fr()).length).toBe(3);
  // Merge the two halves back.
  await clickTimeline(page, 'l:fr', 800);
  await clickTimeline(page, 'l:fr', 1600, ['Shift']);
  await page.getByTestId('timeline-canvas').click({ button: 'right', position: await (async () => { const b = (await page.getByTestId('timeline-canvas').boundingBox())!; const r = (await page.getByTestId('track-l:fr').boundingBox())!; return { x: 30, y: r.y - b.y + r.height / 2 }; })() });
  await page.getByText('Merge subtitles').click();
  expect((await fr()).length).toBe(2);
  // Offset all French subtitles by +0.25 s.
  const before = (await fr())[0].start;
  await page.getByTestId('menu-subtitles').click();
  await page.getByText('Shift timing…').click();
  await page.getByTestId('offset-seconds').fill('0.25');
  await page.getByTestId('offset-seconds').press('Enter');
  await page.getByTestId('apply-offset').click();
  expect((await fr())[0].start).toBe(before + 250);
  // Search and replace.
  await page.getByTestId('menu-subtitles').click();
  await page.getByText('Search and replace…').click();
  await page.getByTestId('find').fill('histoire');
  await page.getByTestId('replace').fill('aventure');
  await page.getByTestId('apply-replace').click();
  await page.keyboard.press('Escape');
  cue = (await fr()).find((c) => c.text.includes('aventure'))!;
  expect(cue).toBeTruthy();
});

test('save, reopen after reload and relink media', async ({ page }) => {
  await openApp(page);
  await importFiles(page, 'landscape.mp4');
  await page.getByTestId('file-input').setInputFiles([fixture('chinese.srt')]);
  await page.keyboard.press('Escape');
  await page.getByTestId('project-name').fill('Mon projet 测试');
  await page.getByTestId('project-name').press('Tab');
  await page.keyboard.press('ControlOrMeta+s');
  await expect(page.getByTestId('toast-success')).toBeVisible();
  const before = await state(page);
  await page.waitForTimeout(1800); // autosave debounce
  await page.reload();
  await expect(page.getByTestId('project-title')).toHaveText('Mon projet 测试');
  const after = await state(page);
  expect(after.project.cues.map((c) => c.text)).toEqual(before.project.cues.map((c) => c.text));
  expect(after.project.cues.map((c) => c.id)).toEqual(before.project.cues.map((c) => c.id));
  expect(after.project.videoClips?.map((c) => c.id)).toEqual(before.project.videoClips?.map((c) => c.id));
  // Files picked with <input type=file> cannot be reopened without the user: they show as offline …
  await expect(page.locator('[data-testid="media-item"][data-name="landscape.mp4"]')).toHaveAttribute('data-status', /offline|permission|ready/);
  if ((await page.locator('[data-testid="media-item"][data-name="landscape.mp4"]').getAttribute('data-status')) !== 'ready') {
    await expect(page.getByTestId('missing-media')).toBeVisible();
    // … and importing the same file relinks them.
    await page.getByTestId('file-input').setInputFiles([fixture('landscape.mp4')]);
    await expect(page.locator('[data-testid="media-item"][data-name="landscape.mp4"]')).toHaveAttribute('data-status', 'ready');
    await expect(page.getByTestId('missing-media')).toBeHidden();
  }
  expect((await state(page)).media.length).toBe(1);
});

test('unsupported codec is reported and the editor keeps working', async ({ page }) => {
  await openApp(page);
  await page.getByTestId('file-input').setInputFiles([fixture('unsupported.avi')]);
  const bad = page.locator('[data-testid="media-item"][data-name="unsupported.avi"]');
  await expect(bad).toHaveAttribute('data-status', 'error');
  await expect(bad).toContainText(/cannot decode|Unsupported/i);
  expect((await state(page)).project.videoClips?.length ?? 0).toBe(0);
  await importFiles(page, 'landscape.mp4');
  expect((await state(page)).project.videoClips?.length).toBe(1);
});

test('memory cleanup: decoders are released when clips and projects go away', async ({ page }) => {
  await openApp(page);
  await importFiles(page, 'landscape.mp4', 'clip.webm');
  await page.locator('[data-testid="media-item"][data-name="clip.webm"]').dblclick();
  await page.keyboard.press('Space');
  await page.waitForTimeout(1500);
  await page.keyboard.press('Space');
  await seekRuler(page, 7000);
  const stats = () => page.evaluate(() => ({ ...(globalThis as unknown as { __vewStats: { openInputs: number; pictureSources: number } }).__vewStats }));
  await expect.poll(async () => (await stats()).pictureSources).toBeGreaterThan(0);
  const heap0 = await page.evaluate(() => (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? 0);
  // Remove everything: new project.
  page.once('dialog', (d) => void d.accept());
  await page.getByTestId('menu-file').click();
  await page.getByText('New project').click();
  await expect.poll(async () => (await stats()).pictureSources, { timeout: 10_000 }).toBe(0);
  await expect.poll(async () => (await stats()).openInputs, { timeout: 10_000 }).toBe(0);
  test.info().annotations.push({ type: 'heap', description: `usedJSHeapSize before cleanup ${heap0}` });
});

test('delete a timeline track: asks first, cancel keeps it, undo restores it, locked tracks cannot be deleted', async ({ page }) => {
  await openApp(page);
  await importFiles(page, 'landscape.mp4', 'music-120bpm.m4a');
  await page.getByTestId('file-input').setInputFiles([fixture('french.srt'), fixture('chinese.srt')]);
  await expect.poll(async () => (await state(page)).project.cues.filter((c) => c.language === 'zh').length).toBeGreaterThan(0);
  if (!((await state(page)).project.backgroundMusic ?? []).length) await page.locator('[data-testid="media-item"][data-name="music-120bpm.m4a"]').dblclick();
  let s = await state(page);
  const fr = s.project.cues.filter((c) => c.language === 'fr' && !c.trackID).length;
  expect(fr).toBeGreaterThan(0);

  // Cancel: nothing changes.
  await page.getByTestId('track-delete-l:fr').click();
  const dialog = page.getByTestId('confirm-dialog');
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId('confirm-title')).toHaveText('Delete the track "FR"?');
  await expect(page.getByTestId('confirm-items')).toHaveText(`${fr} subtitles`);
  // Cancel has the focus: Enter does not delete.
  await expect(page.getByTestId('confirm-cancel')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  expect((await state(page)).project.cues.filter((c) => c.language === 'fr').length).toBe(fr);

  // Confirm: the French row and its subtitles are gone; Chinese is untouched.
  const zh = s.project.cues.filter((c) => c.language === 'zh').length;
  await page.getByTestId('track-delete-l:fr').click();
  await page.getByTestId('confirm-ok').click();
  await expect(page.getByTestId('track-l:fr')).toHaveCount(0);
  s = await state(page);
  expect(s.project.cues.filter((c) => c.language === 'fr').length).toBe(0);
  expect(s.project.cues.filter((c) => c.language === 'zh').length).toBe(zh);

  // Undo brings it back.
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.getByTestId('track-l:fr')).toBeVisible();
  expect((await state(page)).project.cues.filter((c) => c.language === 'fr').length).toBe(fr);

  // A locked track cannot be deleted.
  await page.getByTestId('track-l:zh').getByRole('button', { name: 'Lock', exact: true }).click();
  await expect(page.getByTestId('track-delete-l:zh')).toBeDisabled();

  // Music, then the main video track: the message names what goes with it (subtitles sit on the video's time).
  await page.getByTestId('track-delete-m:0').click();
  await page.getByTestId('confirm-ok').click();
  expect((await state(page)).project.backgroundMusic ?? []).toEqual([]);
  // The track itself goes away, not only its clips.
  await expect(page.getByTestId('track-m:0')).toHaveCount(0);
  await page.getByTestId('track-l:zh').getByRole('button', { name: 'Unlock', exact: true }).click();
  await page.getByTestId('track-delete-main').click();
  await expect(page.getByTestId('confirm-items').locator('li')).toHaveText(['1 video clips', /^\d+ subtitles$/]);
  await page.getByTestId('confirm-ok').click();
  s = await state(page);
  expect(s.project.videoClips ?? []).toEqual([]);
  await expect(page.getByTestId('track-main')).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+z');
  s = await state(page);
  expect(s.project.videoClips?.length).toBe(1);
  expect(s.project.cues.filter((c) => c.language === 'zh').length).toBe(zh);
  await expect(page.getByTestId('track-main')).toHaveCount(1);
});

test('delete an empty music or main video track: the row goes away and comes back with new clips', async ({ page }) => {
  await openApp(page);
  // Empty project: both fixed rows are shown, with nothing on them.
  await expect(page.getByTestId('track-m:0')).toHaveCount(1);
  await page.getByTestId('track-delete-m:0').click();
  await expect(page.getByTestId('confirm-items')).toHaveCount(0);
  await page.getByTestId('confirm-ok').click();
  await expect(page.getByTestId('track-m:0')).toHaveCount(0);
  await page.getByTestId('track-delete-main').click();
  await page.getByTestId('confirm-ok').click();
  await expect(page.getByTestId('track-main')).toHaveCount(0);
  // Undo brings the music row back; redo removes it again.
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.getByTestId('track-main')).toHaveCount(1);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.getByTestId('track-m:0')).toHaveCount(1);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect(page.getByTestId('track-m:0')).toHaveCount(0);
  // Adding video and music shows the rows again.
  await importFiles(page, 'landscape.mp4', 'music-120bpm.m4a');
  await expect(page.getByTestId('track-main')).toHaveCount(1);
  await page.getByTestId('media-item').filter({ hasText: 'music-120bpm' }).dblclick();
  await expect(page.getByTestId('track-m:0')).toHaveCount(1);
});

test('delete a saved project: in-app confirmation, cancel keeps it', async ({ page }) => {
  await openApp(page);
  await importFiles(page, 'landscape.mp4');
  await page.keyboard.press('ControlOrMeta+s');
  await expect(page.getByTestId('toast-success').last()).toContainText('saved');
  // A second project, so the first one (not open) can be deleted.
  page.once('dialog', (d) => void d.accept());
  await page.getByTestId('menu-file').click();
  await page.getByText('New project').click();
  await page.getByTestId('menu-file').click();
  await page.getByTestId('menu-projects').click();
  const rows = page.getByTestId('project-row');
  await expect(rows.first()).toBeVisible();
  const before = await rows.count();
  const del = rows.first().getByRole('button', { name: 'Delete' });
  await del.click();
  await expect(page.getByTestId('confirm-title')).toContainText('Delete the project');
  await expect(page.getByTestId('confirm-permanent')).toHaveText('This cannot be undone.');
  await page.getByTestId('confirm-cancel').click();
  await expect(page.getByTestId('projects-dialog')).toBeVisible();
  await expect(rows).toHaveCount(before);
  await del.click();
  await page.getByTestId('confirm-ok').click();
  await expect(rows).toHaveCount(before - 1);
  await expect(page.getByTestId('projects-dialog')).toBeVisible();
});
