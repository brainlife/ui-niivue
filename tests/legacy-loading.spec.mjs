import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { STREAMLINES, tckBytes } from './fixtures.mjs';

async function openLegacyViewer(page, datatype, meshes) {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(config => { window.config = config; }, { datatype, meshes });
  await page.route('**/index.js', route => {
    if (new URL(route.request().url()).pathname !== '/index.js') return route.continue();
    return route.fulfill({
      contentType: 'text/javascript',
      body: readFileSync(new URL('../index.js', import.meta.url), 'utf8') + '\nwindow.testViewer = nv1;',
    });
  });
  await page.goto('/');
  return errors;
}

for (const datatype of ['neuro/tcks', 'neuro/track/tck']) {
  for (const outcome of ['loaded', 'failed']) {
    test(`${datatype} keeps the loading card until the first bundle has ${outcome}`, async ({ page }) => {
      let release;
      const gate = new Promise(resolve => { release = resolve; });
      const requests = [];
      await page.route('**/legacy/*.tck', async route => {
        requests.push(new URL(route.request().url()).pathname);
        await gate;
        await route.fulfill(outcome === 'failed'
          ? { status: 500, body: 'Unable to load bundle' }
          : { contentType: 'application/octet-stream', body: tckBytes(STREAMLINES) });
      });
      const errors = await openLegacyViewer(page, datatype, [
        { url: '/legacy/first.tck', name: 'first' },
        { url: '/legacy/second.tck', name: 'second' },
      ]);
      try {
        await expect.poll(() => requests.length).toBe(1);
        await expect(page.locator('#loadingOverlay')).toBeVisible();
        await expect(page.locator('#loadingText')).toHaveText('Loading tracts');
        await expect(page.locator('#tractSummary')).toContainText('0 / 2');
        expect(await page.evaluate(() => window.testViewer.meshes.length)).toBe(0);
        expect(await page.evaluate(() => window.testViewer.placeholderText)).toBe('');
      } finally {
        release();
      }
      await expect(page.locator('#loadingOverlay')).toBeHidden();
      const loadedCount = outcome === 'loaded' ? 1 : 0;
      await expect(page.locator('#tractSummary')).toContainText(`${loadedCount} / 2`);
      expect(await page.evaluate(() => window.testViewer.meshes.length)).toBe(loadedCount);
      expect(await page.evaluate(() => window.testViewer.placeholderText)).not.toBe('');
      await expect(page.locator('.tract-row input').first()).toBeChecked({ checked: outcome === 'loaded' });
      expect(requests).toEqual(['/legacy/first.tck']);
      expect(errors).toEqual([]);
    });
  }

  test(`${datatype} dismisses the loading card for an empty bundle list`, async ({ page }) => {
    const errors = await openLegacyViewer(page, datatype, []);
    await expect(page.locator('#tractSummary')).toContainText('0 / 0');
    await expect(page.locator('#loadingOverlay')).toBeHidden();
    expect(await page.evaluate(() => window.testViewer.placeholderText)).not.toBe('');
    expect(errors).toEqual([]);
  });
}
