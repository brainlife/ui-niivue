import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { STREAMLINES, tckBytes, trkBytes, trxBytes } from './fixtures.mjs';

const trxOptions = { groups: { AF_L: [0, 1], CST_R: [2] }, dpv: { FA: [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9] } };

// Small deterministic, world-aligned NIfTI and TCK fixtures.
function nifti(frames = 1) {
  const n = 8, voxels = n ** 3;
  const bytes = Buffer.alloc(352 + voxels * frames * 4);
  bytes.writeInt32LE(348, 0);
  [frames > 1 ? 4 : 3, n, n, n, frames, 1, 1, 1].forEach((v, i) => bytes.writeInt16LE(v, 40 + i * 2));
  bytes.writeInt16LE(16, 70); bytes.writeInt16LE(32, 72);
  for (let i = 0; i < 8; i++) bytes.writeFloatLE(1, 76 + i * 4);
  bytes.writeFloatLE(352, 108); bytes.writeFloatLE(1, 112);
  bytes.writeInt16LE(1, 254);
  for (let row = 0; row < 3; row++) bytes.writeFloatLE(1, 280 + row * 16 + row * 4);
  bytes.write('n+1\0', 344);
  for (let i = 0; i < voxels; i++) bytes.writeFloatLE(frames > 1 ? 1 : i % n, 352 + i * 4);
  return bytes;
}
function tract(offset, streamlines) {
  return tckBytes(streamlines || [[[0, offset, 0], [3, offset + 1, 3], [7, offset, 7]]]);
}
const twoStreamlines = [[[0, 0, 0], [1, 1, 1], [2, 2, 2]], [[5, 5, 5], [6, 6, 6], [7, 7, 7]]];
// Count tract rebuilds (setTractOptions) and record the tract options each addMesh receives.
const SPIES = `
window.tractCalls = { set: 0, add: [] };
{
  const set = nv1.setTractOptions.bind(nv1), add = nv1.addMesh.bind(nv1);
  nv1.setTractOptions = (...args) => { window.tractCalls.set++; return set(...args); };
  nv1.addMesh = (options, ...rest) => { window.tractCalls.add.push(options.tractOptions ? JSON.parse(JSON.stringify(options.tractOptions)) : null); return add(options, ...rest); };
}`;
async function openViewer(page, config) {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(config => { window.config = config; }, config);
  // Test-only access to the real instance without a production debug global.
  await page.route('**/index.js', async route => {
    if (new URL(route.request().url()).pathname !== '/index.js') return route.continue();
    await route.fulfill({ contentType: 'text/javascript', body: readFileSync(new URL('../index.js', import.meta.url), 'utf8') + '\nwindow.testViewer = nv1;' + SPIES});
  });
  await page.route('**/fixture/**', route => {
    const url = route.request().url();
    const body = url.endsWith('preview.tck') ? tckBytes(STREAMLINES.slice(0, 1)) : url.endsWith('tracts.tck') ? tckBytes(STREAMLINES) : url.endsWith('tracts.trk') ? trkBytes(STREAMLINES) :
      url.endsWith('tracts.trx') ? trxBytes(STREAMLINES, trxOptions) : url.endsWith('nogroups.trx') ? trxBytes(STREAMLINES) :
      url.endsWith('partial.trx') ? trxBytes(STREAMLINES, { groups: { AF_L: [0], CST_R: [1] } }) : null;
    if (body) return route.fulfill({ contentType: 'application/octet-stream', body });
    return route.fulfill({ contentType: 'application/octet-stream', body: url.endsWith('two.tck') ? tract(0, twoStreamlines) : url.endsWith('.tck') ? tract(url.includes('right') ? 3 : 1) : nifti(url.includes('csd') ? 6 : 1) });
  });
  await page.goto('/');
  return errors;
}

test('mask loads, uses nearest interpolation, and view controls work', async ({ page }) => {
  const errors = await openViewer(page, { datatype: 'neuro/mask', path: '/fixture/mask.nii', name: 'mask.nii' });
  await expect.poll(() => page.evaluate(() => window.testViewer?.volumes.length)).toBe(1);
  expect(await page.evaluate(() => window.testViewer.volumeIsNearestInterpolation)).toBe(true);
  expect(await page.evaluate(() => window.testViewer.sliceType)).toBe(4);
  await page.selectOption('#sliceType', 'slices');
  expect(await page.evaluate(() => [window.testViewer.sliceType, window.testViewer.showRender])).toEqual([3,0]);
  await page.selectOption('#sliceType', 'combined');
  await page.selectOption('#layoutSelect', '2');
  await page.uncheck('#equalCheck');
  expect(await page.evaluate(() => { const n = window.testViewer; return [n.sliceType,n.multiplanarType,n.showRender,n.isEqualSize]; })).toEqual([3,2,1,false]);
  await expect(page.locator('[role=alert]')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('tract removal resolves shifting indices and radius stays visible', async ({ page }) => {
  const errors = await openViewer(page, { datatype: 'neuro/tcks', meshes: [
    { url: '/fixture/left.tck', name: 'left', rgba255: [255,0,0,255] },
    { url: '/fixture/right.tck', name: 'right', rgba255: [0,255,0,255] },
  ] });
  await expect(page.locator('#tractSummary')).toContainText('1 / 2');
  await page.locator('.tract-row').filter({ hasText: 'right' }).locator('input').check();
  await expect(page.locator('#tractSummary')).toContainText('2 / 2');
  expect(await page.evaluate(() => window.testViewer.meshes.every(m => m.positions.length > 0 && m.tractOptions.fiberRadius > 0))).toBe(true);
  expect(await page.evaluate(() => window.testViewer.meshes.map(m => m.tractOptions.colorBy))).toEqual(['fixed', 'fixed']);
  await page.locator('.tract-row').filter({ hasText: 'left' }).locator('input').uncheck();
  await expect.poll(() => page.evaluate(() => window.testViewer?.meshes.map(m => m.name))).toEqual(['right']);
  await page.locator('#fiberRadius').fill('0.8');
  await page.locator('#fiberRadius').dispatchEvent('change');
  await expect.poll(() => page.evaluate(() => window.testViewer?.meshes[0].tractOptions.fiberRadius)).toBe(0.8);
  await page.click('#tractClearAll');
  await expect.poll(() => page.evaluate(() => window.testViewer?.meshes.length)).toBe(0);
  expect(errors).toEqual([]);
});

test('CSD MZ3 glyphs retain colors and update/toggle without mesh leaks', async ({ page }) => {
  const errors = await openViewer(page, { datatype: 'neuro/csd', path: '/fixture/csd.nii', name: 'lmax2.nii' });
  await expect(page.locator('#csd-status')).toHaveText(/\d+ glyphs/);
  expect(await page.evaluate(() => { const m=window.testViewer.meshes[0]; return m.positions.length > 0 && new Set(m.perVertexColors).size > 10; })).toBe(true);
  await page.evaluate(() => window.testViewer.setCrosshairPos([2,3,4]));
  await expect(page.locator('#csd-status')).toHaveText(/\d+ glyphs/);
  await expect.poll(() => page.evaluate(() => window.testViewer?.meshes.length)).toBe(1);
  await page.screenshot({ path: 'test-results/csd-glyphs.png' });
  await page.uncheck('#csd-visible');
  await expect.poll(() => page.evaluate(() => window.testViewer?.meshes.length)).toBe(0);
  await page.check('#csd-visible');
  await expect(page.locator('#csd-status')).toHaveText(/\d+ glyphs/);
  await expect.poll(() => page.evaluate(() => window.testViewer?.meshes.length)).toBe(1);
  expect(errors).toEqual([]);
});

test('bundled OME-Zarr loader reads a small multiscale store', async ({ page }) => {
  await openViewer(page, { datatype: 'neuro/mask', path: '/fixture/mask.nii', name: 'mask.nii' });
  await expect.poll(() => page.evaluate(() => window.testViewer?.volumes.length)).toBe(1);
  await page.route('**/tiny.zarr/**', route => {
    const path = new URL(route.request().url()).pathname;
    const json = value => route.fulfill({ contentType: 'application/json', body: JSON.stringify(value) });
    if (path.endsWith('/.zgroup')) return json({ zarr_format: 2 });
    if (path === '/tiny.zarr/.zattrs') return json({ multiscales: [{ version: '0.4', axes: ['z','y','x'].map(name => ({ name, type: 'space', unit: 'micrometer' })), datasets: [{ path: '0', coordinateTransformations: [{ type: 'scale', scale: [1,1,1] }] }] }] });
    if (path.endsWith('/0/.zarray')) return json({ zarr_format: 2, shape: [8,8,8], chunks: [8,8,8], dtype: '|u1', compressor: null, fill_value: 0, order: 'C', filters: null });
    if (path.endsWith('/0/0.0.0')) return route.fulfill({ body: Buffer.from(Array.from({length:512}, (_,i) => i % 8)), contentType: 'application/octet-stream' });
    return route.fulfill({ status: 404, body: '' });
  });
  const result = await page.evaluate(async () => {
    const { loadOmeZarrVolumes } = await import('/dist/index.js');
    const volumes = await loadOmeZarrVolumes(location.origin + '/tiny.zarr', { channels: [0] });
    await window.testViewer.loadVolumes(volumes);
    const volume = window.testViewer.volumes[0];
    return { dims: volume.hdr.dims.slice(1,4), spacing: volume.hdr.pixDims.slice(1,4), range: [volume.globalMin,volume.globalMax] };
  });
  expect(result.dims).toEqual([8,8,8]);
  // The loader retains micrometre-valued coordinates; this smoke test does
  // not assert mm conversion or LINC-specific spatial registration.
  expect(result.spacing).toEqual([1,1,1]);
  expect(result.range).toEqual([0,7]);
});


test('single tract ignores a supplied fixed color', async ({ page }) => {
  const errors = await openViewer(page, { datatype: 'neuro/tcks', meshes: [
    { url: '/fixture/left.tck', name: 'left', rgba255: [255,0,0,255] },
  ] });
  await expect(page.locator('#tractSummary')).toContainText('1 / 1');
  expect(await page.evaluate(() => window.testViewer.meshes[0].tractOptions.colorBy)).not.toBe('fixed');
  expect(errors).toEqual([]);
});

test('TCK keeps its first streamline', async ({ page }) => {
  const errors = await openViewer(page, { datatype: 'neuro/tcks', meshes: [{ url: '/fixture/two.tck', name: 'two' }] });
  await expect.poll(() => page.evaluate(() => window.testViewer?.meshes[0]?.trx?.offsets.length)).toBe(3);
  expect(await page.evaluate(() => Array.from(window.testViewer.meshes[0].trx.offsets))).toEqual([0, 3, 6]);
  expect(errors).toEqual([]);
});

for (const [datatype, file] of [['neuro/track/tck', 'tracts.tck'], ['neuro/track/trk', 'tracts.trk'], ['neuro/track/trx', 'tracts.trx']])
  test(`${datatype} loads all three streamlines`, async ({ page }) => {
    const errors = await openViewer(page, { datatype, files: [{ url: '/fixture/' + file, name: file }] });
    await expect.poll(() => page.evaluate(() => window.testViewer?.meshes[0]?.trx?.offsets.length)).toBe(4);
    expect(await page.evaluate(() => window.testViewer.meshes.length)).toBe(1);
    expect(await page.evaluate(() => window.testViewer.meshes[0].tractOptions.fiberRadius)).toBe(0.5);
    expect(errors).toEqual([]);
  });

test('TRX groups and scalars are read', async ({ page }) => {
  const errors = await openViewer(page, { datatype: 'neuro/track/trx', files: [{ url: '/fixture/tracts.trx', name: 'tracts.trx' }] });
  await expect.poll(() => page.evaluate(() => window.testViewer?.meshes[0]?.trx?.offsets.length)).toBe(4);
  expect(await page.evaluate(() => Object.keys(window.testViewer.meshes[0].trx.groups))).toEqual(['AF_L', 'CST_R']);
  expect(await page.evaluate(() => 'FA' in window.testViewer.meshes[0].trx.dpv)).toBe(true);
  expect(errors).toEqual([]);
});

test('zarr-vectors says it is coming and loads nothing', async ({ page }) => {
  const errors = await openViewer(page, { datatype: 'neuro/track/zarr-vectors', files: [{ url: '/fixture/tracts.zarr', name: 'tracts.zarr' }] });
  await expect(page.getByRole('status').filter({ hasText: 'Zarr Vectors support is coming' })).toBeVisible();
  expect(await page.evaluate(() => window.testViewer.meshes.length)).toBe(0);
  expect(errors).toEqual([]);
});

const change = (page, selector, value) => page.locator(selector).fill(value).then(() => page.locator(selector).dispatchEvent('change'));
const trxConfig = file => ({ datatype: 'neuro/track/trx', files: [{ url: '/fixture/' + file, name: file }] });
const options = page => page.evaluate(() => window.testViewer.meshes[0].tractOptions);

test('TRX group list filters streamlines by group', async ({ page }) => {
  const errors = await openViewer(page, trxConfig('tracts.trx'));
  await expect(page.locator('#tractPanel .tract-row')).toHaveText([/AF_L/, /CST_R/]);
  expect((await options(page)).colorBy).toBe('dps:bundle shade');
  await page.locator('.tract-row').filter({ hasText: 'CST_R' }).locator('input').uncheck();
  await expect.poll(async () => (await options(page)).visibleGroups).toEqual(['AF_L']);
  await page.click('#tractClearAll');
  await expect.poll(() => page.evaluate(() => window.testViewer?.meshes[0].visible)).toBe(false);
  await page.click('#tractSelectAll');
  // Every group ticked: no mask at all.
  await expect.poll(async () => (await options(page)).visibleGroups).toBeNull();
  await expect.poll(() => page.evaluate(() => window.testViewer?.meshes[0].visible)).toBe(true);
  expect(errors).toEqual([]);
});

// Streamlines drawn: tessellation makes fiberSides vertices per kept point.
const drawnPoints = page => page.evaluate(() => { const m = window.testViewer.meshes[0]; return m.positions.length / 3 / m.tractOptions.fiberSides; });
const ALL_POINTS = STREAMLINES.flat().length;   // 9

test('streamlines in no TRX group get their own row and are shown', async ({ page }) => {
  const errors = await openViewer(page, trxConfig('partial.trx'));
  await expect(page.locator('#tractPanel .tract-row')).toHaveText([/AF_L\s*1/, /CST_R\s*1/, /Other streamlines\s*1/]);
  await expect.poll(async () => (await options(page)).visibleGroups).toBeNull();
  expect(await page.evaluate(() => Array.from(window.testViewer.meshes[0].trx.dps['bundle shade']).map(Math.floor))).toEqual([0, 1, 2]);
  await expect.poll(() => drawnPoints(page)).toBe(ALL_POINTS);
  await page.click('#tractClearAll');
  await expect.poll(() => page.evaluate(() => window.testViewer?.meshes[0].visible)).toBe(false);
  await page.click('#tractSelectAll');
  await expect.poll(() => page.evaluate(() => window.testViewer?.meshes[0].visible)).toBe(true);
  await expect.poll(async () => (await options(page)).visibleGroups).toBeNull();
  await expect.poll(() => drawnPoints(page)).toBe(ALL_POINTS);
  await page.locator('.tract-row').filter({ hasText: 'Other streamlines' }).locator('input').uncheck();
  await expect.poll(async () => (await options(page)).visibleGroups).toEqual(['AF_L', 'CST_R']);
  await expect.poll(() => drawnPoints(page)).toBe(STREAMLINES[0].length + STREAMLINES[1].length);
  await page.selectOption('#fiberColor', 'global');
  await page.locator('.tract-row').filter({ hasText: 'Other streamlines' }).locator('input').check();
  await expect.poll(async () => (await options(page)).visibleGroups).toBeNull();
  await expect.poll(() => drawnPoints(page)).toBe(ALL_POINTS);
  expect(errors).toEqual([]);
});

test('bundle colour gives streamlines of one group related but different shades', async ({ page }) => {
  const errors = await openViewer(page, trxConfig('tracts.trx'));
  await expect.poll(() => page.evaluate(() => window.testViewer?.meshes.length)).toBe(1);
  await expect.poll(async () => (await options(page))?.colorBy).toBe('dps:bundle shade');
  const result = await page.evaluate(() => {
    const nv = window.testViewer, m = nv.meshes[0], sides = m.tractOptions.fiberSides;
    const rgb = v => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255];
    // Streamlines 0 and 1 are AF_L (3 points each), 2 is CST_R; each point is a ring of `sides` vertices.
    return { colormap: nv.colormaps.includes(m.tractOptions.colormap), a: rgb(m.colors[0]), b: rgb(m.colors[3 * sides]), c: rgb(m.colors[6 * sides]) };
  });
  expect(result.colormap).toBe(true);
  const diff = (x, y) => x.reduce((sum, v, i) => sum + Math.abs(v - y[i]), 0);
  const hue = ([r, g, b]) => { const s = r + g + b; return [r / s, g / s, b / s]; };
  expect(diff(result.a, result.b)).toBeGreaterThan(6);                        // two AF_L streamlines differ
  expect(diff(hue(result.a), hue(result.b)) * 255).toBeLessThan(diff(hue(result.a), hue(result.c)) * 255); // but stay closer in hue than CST_R
  expect(errors).toEqual([]);
});

test('opacity changes the mesh without rebuilding the tracts', async ({ page }) => {
  const errors = await openViewer(page, trxConfig('tracts.trx'));
  await expect(page.locator('#tractPanel .tract-row')).toHaveCount(2);
  await expect.poll(() => page.evaluate(() => window.testViewer?.meshes[0].tractOptions.colorBy)).toBe('dps:bundle shade');
  await page.waitForTimeout(200);
  await page.evaluate(() => {
    window.tractCalls.set = 0;
    const el = document.getElementById('fiberOpacity');
    for (const v of ['0.9', '0.7', '0.5', '0.3']) { el.value = v; el.dispatchEvent(new Event('input')); }
    el.dispatchEvent(new Event('change'));
  });
  await expect.poll(() => page.evaluate(() => window.testViewer?.meshes[0].opacity)).toBe(0.3);
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => window.tractCalls.set)).toBe(0);
  expect(errors).toEqual([]);
});

test('rapid control changes run one pass at a time and end in the latest state', async ({ page }) => {
  const errors = await openViewer(page, trxConfig('tracts.trx'));
  await expect(page.locator('#tractPanel .tract-row')).toHaveCount(2);
  await expect.poll(() => page.evaluate(() => window.testViewer?.meshes[0].tractOptions.colorBy)).toBe('dps:bundle shade');
  await page.waitForTimeout(200);
  await page.evaluate(() => {
    const nv = window.testViewer, inner = nv.setTractOptions;
    const flight = window.flight = { now: 0, max: 0, calls: 0 };
    nv.setTractOptions = async (...args) => {
      flight.now++; flight.calls++; flight.max = Math.max(flight.max, flight.now);
      try { await new Promise(r => setTimeout(r, 50)); return await inner(...args); } finally { flight.now--; }
    };
    const el = document.getElementById('fiberMinLength');
    for (const v of ['1', '2', '3', '4', '5']) { el.value = v; el.dispatchEvent(new Event('change')); }
  });
  await expect.poll(async () => (await options(page)).minLength).toBe(5);
  await page.waitForTimeout(300);
  const flight = await page.evaluate(() => window.flight);
  expect(flight.max).toBe(1);
  expect(flight.calls).toBeLessThanOrEqual(2);
  expect((await options(page)).minLength).toBe(5);
  expect(errors).toEqual([]);
});

test('a file without groups is built once, with the control options', async ({ page }) => {
  const errors = await openViewer(page, trxConfig('nogroups.trx'));
  await expect.poll(() => page.evaluate(() => window.testViewer?.meshes.length)).toBe(1);
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => window.tractCalls.set)).toBe(0);
  const added = await page.evaluate(() => window.tractCalls.add);
  expect(added).toHaveLength(1);
  expect(added[0]).toMatchObject({ fiberRadius: 0.5, fiberSides: 7, decimation: 1, minLength: 0, colorBy: 'global' });
  expect((await options(page)).colorBy).toBe('global');
  expect(errors).toEqual([]);
});

test('tcks bundles are built once each, in their own colours', async ({ page }) => {
  const errors = await openViewer(page, { datatype: 'neuro/tcks', meshes: [
    { url: '/fixture/left.tck', name: 'left', rgba255: [255,0,0,255] },
    { url: '/fixture/right.tck', name: 'right', rgba255: [0,255,0,255] },
  ] });
  await expect(page.locator('#tractSummary')).toContainText('1 / 2');
  await page.locator('.tract-row').filter({ hasText: 'right' }).locator('input').check();
  await expect(page.locator('#tractSummary')).toContainText('2 / 2');
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => window.tractCalls.set)).toBe(0);
  const added = await page.evaluate(() => window.tractCalls.add);
  expect(added.map(o => [o.colorBy, o.fixedColor])).toEqual([['fixed', [255,0,0,255]], ['fixed', [0,255,0,255]]]);
  expect(errors).toEqual([]);
});

test('the loading card stays up until the first tcks bundle has loaded', async ({ page }) => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route('**/slow/left.tck', async route => {
    await gate;
    return route.fulfill({ contentType: 'application/octet-stream', body: tckBytes(STREAMLINES) });
  });
  // As inside brainlife's iframe: the viewer reads the config once (from the parent
  // page) and has no window.config of its own afterwards.
  await page.addInitScript(() => {
    let handed = null;
    Object.defineProperty(window, 'config', { configurable: true, set(value) { handed = value; },
      get() { setTimeout(() => delete window.config); return handed; } });
  });
  const errors = await openViewer(page, { datatype: 'neuro/tcks', meshes: [
    { url: '/slow/left.tck', name: 'left', rgba255: [255,0,0,255] },
    { url: '/fixture/right.tck', name: 'right', rgba255: [0,255,0,255] },
  ] });
  await expect(page.locator('#tractPanel .tract-row')).toHaveCount(2);
  await expect(page.locator('#loadingOverlay')).toBeVisible();
  release();
  await expect(page.locator('#loadingOverlay')).toBeHidden();
  await expect(page.locator('#tractSummary')).toContainText('1 / 2');
  await expect(page.locator('.tract-row').filter({ hasText: 'left' }).locator('input')).toBeChecked();
  expect(errors).toEqual([]);
});

test('scalar colouring prefills the range from the file', async ({ page }) => {
  const errors = await openViewer(page, trxConfig('tracts.trx'));
  await expect(page.locator('#fiberColor option[value="dpv:FA"]')).toHaveText('FA (per point)');
  await page.selectOption('#fiberColor', 'dpv:FA');
  await expect.poll(async () => (await options(page)).colorBy).toBe('dpv:FA');
  expect(Number(await page.inputValue('#fiberCalMin'))).toBeCloseTo(0.1, 5);
  expect(Number(await page.inputValue('#fiberCalMax'))).toBeCloseTo(0.9, 5);
  await expect.poll(async () => (await options(page)).calMax).toBeCloseTo(0.9, 5);
  expect(errors).toEqual([]);
});

test('min length, stride and opacity reach the mesh', async ({ page }) => {
  const errors = await openViewer(page, trxConfig('tracts.trx'));
  await expect.poll(() => page.evaluate(() => window.testViewer?.meshes.length)).toBe(1);
  await change(page, '#fiberMinLength', '10');
  await expect.poll(async () => (await options(page)).minLength).toBe(10);
  await change(page, '#fiberDecimation', '2');
  await expect.poll(async () => (await options(page)).decimation).toBe(2);
  await change(page, '#fiberOpacity', '0.5');
  await expect.poll(() => page.evaluate(() => window.testViewer?.meshes[0].opacity)).toBe(0.5);
  expect(errors).toEqual([]);
});

test('controls changed while the file loads are applied when it arrives', async ({ page }) => {
  await page.route('**/fixture/tracts.trx', async route => { await new Promise(r => setTimeout(r, 800)); await route.fallback(); });
  const errors = await openViewer(page, trxConfig('tracts.trx'));
  await change(page, '#fiberMinLength', '7');
  await expect.poll(() => page.evaluate(() => window.testViewer?.meshes.length)).toBe(1);
  await expect.poll(async () => (await options(page)).minLength).toBe(7);
  expect(errors).toEqual([]);
});

test('a TRX without groups shows no group panel and bundle colour is fixed', async ({ page }) => {
  const errors = await openViewer(page, trxConfig('nogroups.trx'));
  await expect.poll(() => page.evaluate(() => window.testViewer?.meshes.length)).toBe(1);
  await expect(page.locator('#tractPanel')).toBeHidden();
  expect(await page.inputValue('#fiberColor')).toBe('global');
  await page.selectOption('#fiberColor', 'bundle');
  await expect.poll(async () => (await options(page)).colorBy).toBe('fixed');
  expect((await options(page)).groupColors).toBeNull();
  expect(errors).toEqual([]);
});

test('removing a bundle while an apply is in flight does not write to the wrong mesh', async ({ page }) => {
  const errors = await openViewer(page, { datatype: 'neuro/tcks', meshes: [
    { url: '/fixture/left.tck', name: 'left', rgba255: [255,0,0,255] },
    { url: '/fixture/right.tck', name: 'right', rgba255: [0,255,0,255] },
  ] });
  await expect(page.locator('#tractSummary')).toContainText('1 / 2');
  await page.locator('.tract-row').filter({ hasText: 'right' }).locator('input').check();
  await expect(page.locator('#tractSummary')).toContainText('2 / 2');
  // Hold the first setTractOptions call (for 'left') and record every setMesh call after that.
  await page.evaluate(() => {
    const nv = window.testViewer;
    let release; const gate = new Promise(r => { release = r; });
    window.releaseGate = release; window.setMeshCalls = [];
    const setTractOptions = nv.setTractOptions.bind(nv), setMesh = nv.setMesh.bind(nv);
    let first = true;
    nv.setTractOptions = async (...args) => { if (first) { first = false; await gate; } return setTractOptions(...args); };
    nv.setMesh = (i, opts) => { window.setMeshCalls.push(nv.meshes[i]?.name); return setMesh(i, opts); };
  });
  await page.evaluate(() => { const el = document.getElementById('fiberRadius'); el.value = '0.3'; el.dispatchEvent(new Event('change')); });
  await page.locator('.tract-row').filter({ hasText: 'left' }).locator('input').uncheck();
  await expect.poll(() => page.evaluate(() => window.testViewer?.meshes.map(m => m.name))).toEqual(['right']);
  await page.evaluate(() => window.releaseGate());
  await expect.poll(() => page.evaluate(() => window.setMeshCalls.length)).toBeGreaterThan(0);
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => window.setMeshCalls)).toEqual(['right']);
  expect(errors).toEqual([]);
});

test('tract mode opens on multiplanar + 3D and single-slice views hide the render', async ({ page }) => {
  const errors = await openViewer(page, trxConfig('tracts.trx'));
  await expect.poll(() => page.evaluate(() => window.testViewer?.meshes.length)).toBe(1);
  expect(await page.evaluate(() => [window.testViewer.sliceType, window.testViewer.showRender])).toEqual([3, 1]);
  expect(await page.inputValue('#sliceType')).toBe('combined');
  for (const [view, type] of [['axial', 0], ['coronal', 1], ['sagittal', 2]]) {
    await page.selectOption('#sliceType', view);
    expect(await page.evaluate(() => [window.testViewer.sliceType, window.testViewer.showRender])).toEqual([type, 0]);
  }
  expect(errors).toEqual([]);
});

test('the volume viewer still starts on 3D only', async ({ page }) => {
  await openViewer(page, { datatype: 'neuro/mask', path: '/fixture/mask.nii', name: 'mask.nii' });
  await expect.poll(() => page.evaluate(() => window.testViewer?.volumes.length)).toBe(1);
  expect(await page.evaluate(() => window.testViewer.sliceType)).toBe(4);
  expect(await page.inputValue('#sliceType')).toBe('3d');
});

test('the axial tile draws tracts without a background volume', async ({ page }) => {
  const errors = await openViewer(page, trxConfig('tracts.trx'));
  await expect.poll(() => page.evaluate(() => window.testViewer?.meshes.length)).toBe(1);
  await page.selectOption('#sliceType', 'axial');
  await page.waitForTimeout(500);
  // Compare the tile with the tracts shown against the same view with them hidden
  // (the empty-background rendering), counting pixels that differ.
  const shown = (await page.locator('#gl1').screenshot()).toString('base64');
  await page.evaluate(() => { window.testViewer.setMesh(0, { visible: false }); });
  await page.waitForTimeout(500);
  const hidden = (await page.locator('#gl1').screenshot()).toString('base64');
  const differing = await page.evaluate(async ([a, b]) => {
    const read = async b64 => {
      const bmp = await createImageBitmap(await (await fetch('data:image/png;base64,' + b64)).blob());
      const ctx = new OffscreenCanvas(bmp.width, bmp.height).getContext('2d');
      ctx.drawImage(bmp, 0, 0);
      return ctx.getImageData(0, 0, bmp.width, bmp.height).data;
    };
    const [x, y] = [await read(a), await read(b)];
    let count = 0;
    for (let i = 0; i < x.length; i += 4) if (Math.abs(x[i]-y[i]) + Math.abs(x[i+1]-y[i+1]) + Math.abs(x[i+2]-y[i+2]) > 60) count++;
    return count;
  }, [shown, hidden]);
  console.log('pixels drawn by the tracts in the axial tile:', differing);
  expect(differing).toBeGreaterThan(50);
  expect(errors).toEqual([]);
});

test('a background volume loads before the tracts', async ({ page }) => {
  const errors = await openViewer(page, { ...trxConfig('tracts.trx'), background: { url: '/fixture/mask.nii', name: 'mask.nii' } });
  await expect.poll(() => page.evaluate(() => window.testViewer?.meshes.length)).toBe(1);
  expect(await page.evaluate(() => window.testViewer.volumes.length)).toBe(1);
  expect(errors).toEqual([]);
});

test('with a background, the 3D view opens cut away and X, Y and Z move the cut', async ({ page }) => {
  const errors = await openViewer(page, { ...trxConfig('tracts.trx'), background: { url: '/fixture/mask.nii', name: 'mask.nii' } });
  await expect.poll(() => page.evaluate(() => window.testViewer?.meshes.length)).toBe(1);
  await expect(page.locator('#clipControls')).toBeVisible();
  await expect(page.locator('#clipCheck')).toBeChecked();
  const planes = () => page.evaluate(() => { const nv = window.testViewer; return [nv.isClipPlaneCutaway, [0, 1, 2].map(i => nv.getClipPlaneDepthAziElev(i)), nv.clipPlaneColor[3]]; });
  // The cut removes what lies left of X, behind Y and above Z; Y starts fully forward so the cut runs front to back.
  expect(await planes()).toEqual([true, [[0, 90, 0], [0, 0, -90], [1, 180, 0]], 0]);
  await page.locator('#clipX').fill('0.4');
  await page.locator('#clipY').fill('-0.2');
  await page.locator('#clipZ').fill('0.3');
  await expect.poll(async () => (await planes())[1].map(plane => Number(plane[0].toFixed(5)))).toEqual([0.4, -0.3, -0.2]);
  await page.uncheck('#clipCheck');
  await expect.poll(async () => (await planes())[0]).toBe(false);
  expect((await planes())[1][0][0]).toBe(2);
  await page.check('#clipCheck');
  await expect.poll(async () => (await planes())[1].map(plane => Number(plane[0].toFixed(5)))).toEqual([0.4, -0.3, -0.2]);
  expect(errors).toEqual([]);
});

test('WMC bundles from the tractview config load as groups in their manifest colours, with surfaces', async ({ page }) => {
  const requested = [];
  const bundles = {
    '1.json': { coords: [[[0, 10, 20], [0, 0, 0], [0, 0, 0]], [[0, 10, 20], [2, 2, 2], [0, 0, 0]]] },  // axes layout
    '2.json': { coords: [[[0, 0, 0], [0, 0, 10], [0, 0, 20], [0, 0, 30]]] },                         // points layout
    'bad.json': { coords: [[[0, 1]]] },
  };
  const vtk = '# vtk DataFile Version 3.0\nsurface\nASCII\nDATASET POLYDATA\nPOINTS 3 float\n0 0 0\n10 0 0\n0 10 0\nPOLYGONS 1 4\n3 0 1 2\n';
  await page.route('**/wmcdata/**', route => {
    const url = new URL(route.request().url());
    requested.push(url.pathname + url.search);
    const file = url.pathname.split('/').pop();
    if (file.endsWith('.vtk')) return route.fulfill({ contentType: 'application/octet-stream', body: vtk });
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify(bundles[file]) });
  });
  await page.addInitScript(() => localStorage.setItem('jwt', 'TOKEN'));
  const errors = await openViewer(page, {
    tracts: [
      { name: 'forceps minor', color: [1, 0, 0], filename: '1.json', url: '/wmcdata/tracts/1.json' },
      { name: 'CST R', color: [0, 0, 1], filename: '2.json', url: '/wmcdata/tracts/2.json' },
      { name: 'broken', filename: 'bad.json', url: '/wmcdata/tracts/bad.json' },
    ],
    surfaces: [{ name: 'Left-Cerebral-White-Matter', color: { r: 245, g: 245, b: 245 }, url: '/wmcdata/surfaces/2.vtk' }],
  });
  await expect(page.locator('#tractPanel .tract-row')).toHaveText([/forceps minor\s*2/, /CST R\s*1/]);
  await expect(page.locator('#tractPanel .tract-row').first().locator('.tract-swatch')).toHaveCSS('background-color', 'rgb(255, 0, 0)');
  await expect.poll(async () => (await options(page))?.colorBy).toBe('dps:bundle shade');
  await expect(page.locator('#tractBanner')).toContainText('Could not load: broken');
  await expect.poll(() => page.evaluate(() => window.testViewer.meshes.map(m => [m.name, m.opacity < 1]))).toEqual([['wmc.trx', false], ['Left-Cerebral-White-Matter', true]]);
  expect(requested.every(path => path.includes('at=TOKEN'))).toBe(true);
  expect(errors).toEqual([]);
});

test('the mouse wheel zooms the 3D view and leaves the cut alone', async ({ page }) => {
  const errors = await openViewer(page, { ...trxConfig('tracts.trx'), background: { url: '/fixture/mask.nii', name: 'mask.nii' } });
  await expect.poll(() => page.evaluate(() => window.testViewer?.meshes.length)).toBe(1);
  await expect(page.locator('#clipCheck')).toBeChecked();
  // The centre of the 3D tile, in client pixels.
  const at = await page.evaluate(() => {
    const nv = window.testViewer, canvas = document.getElementById('gl1'), rect = canvas.getBoundingClientRect();
    for (let y = rect.top + 2; y < rect.bottom; y += 6) for (let x = rect.left + 2; x < rect.right; x += 6) {
      const px = nv.clientToCanvas(x, y);
      if (px && nv.hitTest(px[0], px[1])?.isRender) return { x: x + 20, y: y + 20 };
    }
    return null;
  });
  expect(at).not.toBeNull();
  const state = () => page.evaluate(() => [window.testViewer.scaleMultiplier, window.testViewer.getClipPlaneDepthAziElev(0)[0]]);
  const [zoom, depth] = await state();
  await page.mouse.move(at.x, at.y);
  await page.mouse.wheel(0, -300);
  await expect.poll(async () => (await state())[0]).toBeGreaterThan(zoom);
  expect((await state())[1]).toBe(depth);
  for (const _ of [1, 2, 3]) await page.mouse.wheel(0, 300);
  await expect.poll(async () => (await state())[0]).toBeLessThan(zoom);
  expect((await state())[1]).toBe(depth);
  expect(errors).toEqual([]);
});

test('without a background, or when it fails to load, there is no clip to show', async ({ page }) => {
  await openViewer(page, { ...trxConfig('tracts.trx'), background: { url: '/missing/bg.nii', name: 'missing.nii' } });
  await expect.poll(() => page.evaluate(() => window.testViewer?.meshes.length)).toBe(1);
  await expect(page.locator('#clipControls')).toBeHidden();
  expect(await page.evaluate(() => window.testViewer.isClipPlaneCutaway)).toBe(false);
  await openViewer(page, trxConfig('tracts.trx'));
  await expect.poll(() => page.evaluate(() => window.testViewer?.meshes.length)).toBe(1);
  await expect(page.locator('#screenshotBtn')).toBeVisible();
  await expect(page.locator('#clipControls')).toBeHidden();
  expect(await page.evaluate(() => window.testViewer.isClipPlaneCutaway)).toBe(false);
});

test('controls are grouped as View, Tracts and 3D brain; tract groups only show for tracts', async ({ page }) => {
  await openViewer(page, { ...trxConfig('tracts.trx'), background: { url: '/fixture/mask.nii', name: 'mask.nii' } });
  await expect.poll(() => page.evaluate(() => window.testViewer?.meshes.length)).toBe(1);
  await expect(page.locator('header fieldset:visible legend')).toHaveText(['View', 'Tracts', '3D brain']);
  await page.selectOption('#fiberColor', 'dpv:FA');
  for (const [group, ids] of Object.entries({ View: ['sliceType', 'layoutSelect', 'equalCheck', 'screenshotBtn'],
    Tracts: ['fiberColor', 'fiberColormap', 'fiberCalMin', 'fiberCalMax', 'fiberRadius', 'fiberDecimation', 'fiberMinLength', 'fiberOpacity'],
    '3D brain': ['clipCheck', 'clipX', 'clipY', 'clipZ'] }))
    for (const id of ids) await expect(page.locator('header fieldset').filter({ has: page.locator('legend', { hasText: group }) }).locator('#' + id)).toBeVisible();
  await openViewer(page, { datatype: 'neuro/mask', path: '/fixture/mask.nii', name: 'mask.nii' });
  await expect.poll(() => page.evaluate(() => window.testViewer?.volumes.length)).toBe(1);
  await expect(page.locator('header fieldset:visible legend')).toHaveText(['View']);
  await expect(page.locator('#screenshotBtn')).toBeHidden();
});

test('the screenshot button downloads tracts.png', async ({ page }) => {
  const errors = await openViewer(page, trxConfig('tracts.trx'));
  await expect.poll(() => page.evaluate(() => window.testViewer?.meshes.length)).toBe(1);
  const download = page.waitForEvent('download');
  await page.click('#screenshotBtn');
  expect((await download).suggestedFilename()).toBe('tracts.png');
  expect(errors).toEqual([]);
});

test('a background that fails to load is reported and the tracts still load', async ({ page }) => {
  await page.route('**/missing/bg.nii', route => route.fulfill({ status: 404, body: '' }));
  const errors = await openViewer(page, { ...trxConfig('tracts.trx'), background: { url: '/missing/bg.nii', name: 'missing.nii' } });
  await expect.poll(() => page.evaluate(() => window.testViewer?.meshes.length)).toBe(1);
  expect(await page.evaluate(() => window.testViewer.volumes.length)).toBe(0);
  await expect(page.locator('#tractBanner')).toContainText('Background image could not be loaded');
  expect(errors).toEqual([]);
});

const tckSize = tckBytes(STREAMLINES).length;
const budgeted = extra => ({ datatype: 'neuro/track/tck', budgetBytes: 10, files: [{ url: '/fixture/tracts.tck', name: 'tracts.tck', size: tckSize, ...extra }] });
const offsets = page => page.evaluate(() => window.testViewer?.meshes.map(m => m.trx?.offsets.length) ?? null);

test('over budget with a preview loads the preview, then the full file on request', async ({ page }) => {
  const errors = await openViewer(page, budgeted({ previewUrl: '/fixture/preview.tck' }));
  await expect.poll(() => offsets(page)).toEqual([2]);
  const banner = page.locator('#tractBanner');
  await expect(banner.locator('[data-line=budget]')).toHaveText(/^Preview: 1 streamline · Load full \(\d+ KB\)$/);
  await page.fill('#fiberRadius', '0.4');
  await page.locator('#fiberRadius').dispatchEvent('change');
  const messages = [];
  page.once('dialog', d => { messages.push(d.message()); d.accept(); });
  await page.getByRole('button', { name: /Load full/ }).click();
  await expect.poll(() => offsets(page)).toEqual([4]);
  expect(messages[0]).toContain('KB');
  await expect(banner).not.toContainText('Preview');
  await expect.poll(() => page.evaluate(() => window.testViewer.meshes[0].tractOptions.fiberRadius)).toBe(0.4);
  expect(errors).toEqual([]);
});

test('the preview banner gives the full streamline count when the host knows it', async ({ page }) => {
  const errors = await openViewer(page, budgeted({ previewUrl: '/fixture/preview.tck', streamlines: 3 }));
  await expect.poll(() => offsets(page)).toEqual([2]);
  await expect(page.locator('#tractBanner [data-line=budget]')).toHaveText(/^Preview: 1 of 3 streamlines · Load full \(\d+ KB\)$/);
  expect(errors).toEqual([]);
});

test('declining the full load keeps the preview', async ({ page }) => {
  const errors = await openViewer(page, budgeted({ previewUrl: '/fixture/preview.tck' }));
  await expect.poll(() => offsets(page)).toEqual([2]);
  page.once('dialog', d => d.dismiss());
  await page.getByRole('button', { name: /Load full/ }).click();
  await page.waitForTimeout(300);
  expect(await offsets(page)).toEqual([2]);
  await expect(page.locator('#tractBanner')).toContainText('Preview');
  expect(errors).toEqual([]);
});

test('over budget without a preview asks first; declining loads nothing', async ({ page }) => {
  page.once('dialog', d => d.dismiss());
  const errors = await openViewer(page, budgeted({}));
  await expect(page.locator('#tractBanner')).toContainText('Not loaded');
  expect(await offsets(page)).toEqual([]);
  expect(errors).toEqual([]);
});

test('over budget without a preview loads when the dialog is accepted', async ({ page }) => {
  page.once('dialog', d => d.accept());
  const errors = await openViewer(page, budgeted({}));
  await expect.poll(() => offsets(page)).toEqual([4]);
  expect(errors).toEqual([]);
});

test('a file of unknown size loads directly without a dialog', async ({ page }) => {
  let dialogs = 0;
  page.on('dialog', d => { dialogs++; d.dismiss(); });
  const errors = await openViewer(page, budgeted({ size: undefined }));
  await expect.poll(() => offsets(page)).toEqual([4]);
  expect(dialogs).toBe(0);
  expect(errors).toEqual([]);
});

test('budget messages sit beside the background failure message', async ({ page }) => {
  await page.route('**/missing/bg.nii', route => route.fulfill({ status: 404, body: '' }));
  page.once('dialog', d => d.dismiss());
  const errors = await openViewer(page, { ...budgeted({}), background: { url: '/missing/bg.nii', name: 'missing.nii' } });
  const banner = page.locator('#tractBanner');
  await expect(banner).toContainText('Not loaded');
  await expect(banner).toContainText('Background image could not be loaded');
  expect(errors).toEqual([]);
});

test('a brainlife badge links out, the Shaders footer is gone, and the chrome uses one font', async ({ page }) => {
  const errors = await openViewer(page, trxConfig('tracts.trx'));
  await expect.poll(() => page.evaluate(() => window.testViewer?.meshes.length)).toBe(1);
  const badge = page.locator('#brainlifeBadge');
  await expect(badge).toBeVisible();
  const logo = badge.locator('a[href="https://brainlife.io"]');
  await expect(logo).toHaveAttribute('target', '_blank');
  await expect(logo.locator('img')).toHaveJSProperty('complete', true);
  expect(await logo.locator('img').evaluate(img => img.naturalWidth)).toBeGreaterThan(0);
  const niivue = badge.locator('a[href="https://niivue.com"]');
  await expect(niivue).toHaveText(/powered by NiiVue/i);
  await expect(niivue).toHaveAttribute('target', '_blank');
  await expect(page.locator('#shaders')).toHaveCount(0);
  await expect(page.getByText('Shaders:')).toHaveCount(0);
  // The badge sits inside the viewer area and clear of the group panel.
  const [box, panel, main] = await Promise.all([badge.boundingBox(), page.locator('#tractPanel').boundingBox(), page.locator('#canvas-container').boundingBox()]);
  expect(box.x).toBeGreaterThan(panel.x + panel.width);
  expect(box.y + box.height).toBeLessThanOrEqual(main.y + main.height);
  const fonts = await page.evaluate(() => ['label[for="sliceType"]', '#sliceType', '#tractSelectAll', '.tract-row', 'header legend']
    .map(selector => getComputedStyle(document.querySelector(selector)).fontFamily));
  expect(new Set(fonts).size).toBe(1);
  expect(fonts[0]).toContain('DM Sans');
  expect(await page.evaluate(() => document.fonts.load('12px "DM Sans Variable"').then(faces => faces.length))).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});

test('colormap, min and max show only when colouring by a value from the file', async ({ page }) => {
  await openViewer(page, trxConfig('tracts.trx'));
  await expect.poll(() => page.evaluate(() => window.testViewer?.meshes.length)).toBe(1);
  await expect(page.locator('#fiberColor')).toHaveValue('bundle');
  for (const id of ['fiberColormap', 'fiberCalMin', 'fiberCalMax']) await expect(page.locator('#' + id)).toBeHidden();
  await page.selectOption('#fiberColor', 'dpv:FA');
  for (const id of ['fiberColormap', 'fiberCalMin', 'fiberCalMax']) await expect(page.locator('#' + id)).toBeVisible();
  await page.selectOption('#fiberColormap', 'winter');
  await expect.poll(async () => (await options(page)).colormap).toBe('winter');
  await page.selectOption('#fiberColor', 'global');
  await expect(page.locator('#fiberColormap')).toBeHidden();
});

test('a loading card covers the canvas while WMC bundles load, in place of "No image loaded"', async ({ page }) => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route('**/wmcdata/**', async route => {
    const file = new URL(route.request().url()).pathname.split('/').pop();
    if (file === '2.json') await gate;
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ coords: [[[0, 0, 0], [0, 0, 10], [0, 0, 20]]] }) });
  });
  const errors = await openViewer(page, { tracts: [
    { name: 'A', color: [1, 0, 0], url: '/wmcdata/tracts/1.json' },
    { name: 'B', color: [0, 0, 1], url: '/wmcdata/tracts/2.json' },
  ] });
  await expect(page.locator('#loadingOverlay')).toBeVisible();
  await expect(page.locator('#loadingText')).toHaveText('Loading bundles: 2 of 2');
  await expect(page.locator('#loadingProgress')).toHaveJSProperty('value', 1);
  expect(await page.evaluate(() => window.testViewer.placeholderText)).toBe('');
  await expect(page.locator('#tractBanner')).toBeHidden();
  release();
  await expect(page.locator('#loadingOverlay')).toBeHidden();
  await expect(page.locator('#tractPanel .tract-row')).toHaveCount(2);
  expect(await page.evaluate(() => window.testViewer.placeholderText)).not.toBe('');
  await expect(page.locator('#tractBanner')).toBeHidden();
  expect(errors).toEqual([]);
});
