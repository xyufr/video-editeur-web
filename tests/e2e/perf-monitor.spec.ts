import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { importFiles, openApp } from './helpers';

test('Performance Monitor V2: toggle, shortcut guard, modes, settings diagnostics, and privacy-safe JSON export', async ({ page }, info) => {
  await openApp(page);

  // Default OFF on fresh load
  await expect(page.getByTestId('perf-overlay')).toBeHidden();

  // Status bar button toggles overlay ON -> shows IDLE when no media
  await page.getByTestId('perf-toggle-btn').click();
  await expect(page.getByTestId('perf-overlay')).toBeVisible();
  await expect(page.getByTestId('perf-status-badge')).toHaveText('IDLE');

  // Switch across modes: Detailed -> Graphs -> Compact -> Micro -> Compact
  await page.getByTestId('perf-mode-detailed').click();
  await expect(page.getByTestId('perf-detailed-body')).toBeVisible();
  await page.getByTestId('perf-mode-graph').click();
  await expect(page.getByTestId('perf-graph-body')).toBeVisible();
  await page.getByTestId('perf-mode-compact').click();
  await expect(page.getByTestId('perf-compact-body')).toBeVisible();

  // Shortcut must NOT trigger while typing in a text input
  const search = page.locator('input[type="search"]');
  await search.focus();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+P' : 'Control+Shift+P');
  await expect(page.getByTestId('perf-overlay')).toBeVisible();
  await search.blur();

  // Close via overlay button, then reopen via Settings -> Diagnostics
  await page.getByTestId('perf-close').click();
  await expect(page.getByTestId('perf-overlay')).toBeHidden();

  await page.getByTestId('settings').click();
  await expect(page.getByTestId('settings-dialog')).toBeVisible();
  await page.getByTestId('settings-tab-diagnostics').click();
  await expect(page.getByTestId('perf-settings-section')).toBeVisible();
  await page.getByTestId('perf-setting-visible').check();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('perf-overlay')).toBeVisible();

  // Import video -> transitions to PAUSED, then play -> LIVE, then pause -> PAUSED
  await importFiles(page, 'landscape.mp4');
  await expect(page.getByTestId('perf-status-badge')).toHaveText('PAUSED');
  await page.getByTestId('play').click();
  await expect(page.getByTestId('perf-status-badge')).toHaveText('LIVE');
  await page.waitForTimeout(1200);
  await page.getByTestId('play').click();
  await expect(page.getByTestId('perf-status-badge')).toHaveText('PAUSED');

  // Export sanitized JSON report -> verify filename format and zero filename/PII leakage
  const out = join(info.outputDir, 'perf-report.json');
  const [dl] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('perf-export-json').click(),
  ]);
  expect(dl.suggestedFilename()).toMatch(/^video-editor-performance-\d{8}-\d{6}\.json$/);
  await dl.saveAs(out);
  const raw = readFileSync(out, 'utf8');
  expect(raw).not.toContain('landscape.mp4');
  expect(raw).not.toContain('local:');
  const parsed = JSON.parse(raw) as { schemaVersion: number; snapshot: { rendering: { renderer: string } } };
  expect(parsed.schemaVersion).toBe(2);
  expect(['WebGL 2', 'Canvas 2D']).toContain(parsed.snapshot.rendering.renderer);
});
