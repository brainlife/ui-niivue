import test from 'node:test';
import assert from 'node:assert/strict';
import { BUNDLE_SHADE, bundleColormapName, bundlePalette, bundleShadeColormap, bundleShadeValues, groupPalette, scalarChoices, tractOptionsFor, ungroupedGroup } from './tract-controls.js';

const base = { color: 'global', colormap: 'inferno', calMin: 0.2, calMax: 0.9, radius: 0.1, stride: 2, minLength: 10, visibleGroups: [] };

test('groupPalette gives golden-angle colours by index', () => {
  const p = groupPalette(['A', 'B', 'C']);
  assert.deepEqual(Object.keys(p), ['A', 'B', 'C']);
  const expected = i => [0, 2 * Math.PI / 3, 4 * Math.PI / 3].map(ph => Math.round(145 + 100 * Math.cos(i * 137.508 * Math.PI / 180 + ph))).concat(255);
  assert.deepEqual(p.B, expected(1)); assert.deepEqual(p.C, expected(2));
  for (const c of Object.values(p)) { assert.equal(c.length, 4); assert.equal(c[3], 255); }
  assert.notDeepEqual(p.A, p.B);
  assert.deepEqual(groupPalette(['X']).X, p.A);
});

test('scalarChoices labels per-point and per-streamline scalars', () => {
  const trx = { dpv: { FA: new Float32Array(1) }, dps: { len: new Float32Array(1) } };
  assert.deepEqual(scalarChoices(trx), [
    { value: 'dpv:FA', label: 'FA (per point)' },
    { value: 'dps:len', label: 'len (per streamline)' },
  ]);
  assert.deepEqual(scalarChoices(undefined), []);
  assert.deepEqual(scalarChoices({}), []);
});

test('local and global direction colouring', () => {
  assert.equal(tractOptionsFor({ ...base, color: 'local' }, { groupNames: [] }).colorBy, '');
  assert.equal(tractOptionsFor({ ...base, color: 'global' }, { groupNames: [] }).colorBy, 'global');
});

test('scalar colouring passes colormap and range through', () => {
  const o = tractOptionsFor({ ...base, color: 'dpv:FA' }, { groupNames: [] });
  assert.equal(o.colorBy, 'dpv:FA'); assert.equal(o.colormap, 'inferno'); assert.equal(o.calMin, 0.2); assert.equal(o.calMax, 0.9);
  assert.equal(tractOptionsFor({ ...base, color: 'dps:len' }, { groupNames: [] }).colorBy, 'dps:len');
});

test('common options are always set', () => {
  const o = tractOptionsFor(base, { groupNames: ['A'] });
  assert.equal(o.fiberRadius, 0.1); assert.equal(o.fiberSides, 7); assert.equal(o.decimation, 2); assert.equal(o.minLength, 10);
  assert.deepEqual(o.visibleGroups, []);
  assert.equal(tractOptionsFor(base, { groupNames: [] }).visibleGroups, null);
});

test('bundle colour without groups falls back to a fixed colour', () => {
  const o = tractOptionsFor({ ...base, color: 'bundle', visibleGroups: [] }, { groupNames: [], fileColor: [1, 2, 3, 255] });
  assert.equal(o.colorBy, 'fixed'); assert.deepEqual(o.fixedColor, [1, 2, 3, 255]); assert.equal(o.groupColors, null); assert.equal(o.visibleGroups, null);
  assert.deepEqual(tractOptionsFor({ ...base, color: 'bundle' }, { groupNames: [] }).fixedColor, [255, 255, 255, 255]);
});

test('bundle colour with groups shades each streamline within its group colour, for visible groups only', () => {
  const o = tractOptionsFor({ ...base, color: 'bundle', visibleGroups: ['B'] }, { groupNames: ['A', 'B'] });
  assert.equal(o.colorBy, `dps:${BUNDLE_SHADE}`);
  assert.equal(o.colormap, bundleColormapName(bundlePalette(['A', 'B'])));
  assert.equal(o.calMin, 0); assert.equal(o.calMax, 2);
  assert.equal(o.groupColors, null);
  assert.deepEqual(o.visibleGroups, ['B']);
});

test('each streamline gets a stable shade inside its group band', () => {
  const groups = { A: Uint32Array.from([0, 1, 2, 3]), B: Uint32Array.from([4, 5]) };
  const v = bundleShadeValues(groups, ['A', 'B'], 6);
  assert.equal(v.length, 6);
  for (const i of [0, 1, 2, 3]) assert.ok(v[i] >= 0.15 && v[i] <= 0.85, `A ${v[i]}`);
  for (const i of [4, 5]) assert.ok(v[i] >= 1.15 && v[i] <= 1.85, `B ${v[i]}`);
  assert.ok(new Set(Array.from(v.slice(0, 4))).size > 1, 'streamlines in a group differ');
  assert.deepEqual(Array.from(bundleShadeValues(groups, ['A', 'B'], 6)), Array.from(v), 'same shades every time');
});

test('the shade colormap keeps each group colour, from slightly darker to slightly lighter', () => {
  const names = ['A', 'B', 'C'], palette = groupPalette(names), cmap = bundleShadeColormap(bundlePalette(names));
  assert.equal(cmap.R.length, 256); assert.deepEqual(cmap.I, Array.from({ length: 256 }, (_, i) => i));
  const at = v => Math.round(v / 3 * 255);
  const rgb = i => [cmap.R[i], cmap.G[i], cmap.B[i]];
  const sum = c => c[0] + c[1] + c[2];
  for (const [g, name] of names.entries()) {
    const dark = rgb(at(g + 0.15)), mid = rgb(at(g + 0.5)), light = rgb(at(g + 0.85));
    assert.ok(sum(dark) < sum(mid) && sum(mid) < sum(light), `${name} runs dark to light`);
    mid.forEach((c, k) => assert.ok(Math.abs(c - palette[name][k]) <= 24, `${name} middle is its list colour`));
  }
});

test('bundle colours come from the file when given, otherwise from the palette', () => {
  const names = ['A', 'B'];
  assert.deepEqual(bundlePalette(names), names.map(n => groupPalette(names)[n]));
  assert.deepEqual(bundlePalette(names, { B: [255, 0, 0, 255] }), [groupPalette(names).A, [255, 0, 0, 255]]);
  assert.notEqual(bundleColormapName(bundlePalette(names)), bundleColormapName(bundlePalette(names, { B: [255, 0, 0, 255] })));
  const o = tractOptionsFor({ ...base, color: 'bundle', visibleGroups: names }, { groupNames: names, groupColors: { B: [255, 0, 0, 255] } });
  assert.equal(o.colormap, bundleColormapName(bundlePalette(names, { B: [255, 0, 0, 255] })));
});

test('the shade scalar is not offered as a colour choice', () => {
  assert.deepEqual(scalarChoices({ dps: { [BUNDLE_SHADE]: new Float32Array(1), FA: new Float32Array(1) } }).map(c => c.value), ['dps:FA']);
});

test('non-bundle colouring leaves group colours unset but keeps group visibility', () => {
  const o = tractOptionsFor({ ...base, color: 'global', visibleGroups: ['A'] }, { groupNames: ['A', 'B'] });
  assert.equal(o.groupColors, null); assert.deepEqual(o.visibleGroups, ['A']);
});

test('fixed colour uses the file colour', () => {
  const o = tractOptionsFor({ ...base, color: 'fixed' }, { groupNames: [], fileColor: [9, 9, 9, 255] });
  assert.equal(o.colorBy, 'fixed'); assert.deepEqual(o.fixedColor, [9, 9, 9, 255]);
});

test('every group ticked sends no visibility mask, and bundle colour still shades every group', () => {
  const o = tractOptionsFor({ ...base, color: 'bundle', visibleGroups: ['A', 'B'] }, { groupNames: ['A', 'B'] });
  assert.equal(o.visibleGroups, null);
  assert.equal(o.colorBy, `dps:${BUNDLE_SHADE}`);
  assert.equal(tractOptionsFor({ ...base, visibleGroups: ['B', 'A'] }, { groupNames: ['A', 'B'] }).visibleGroups, null);
});

test('an empty range box sends no calMin or calMax key', () => {
  const o = tractOptionsFor({ ...base, color: 'dpv:FA', calMin: undefined, calMax: undefined }, { groupNames: [] });
  assert.equal('calMin' in o, false); assert.equal('calMax' in o, false);
  const half = tractOptionsFor({ ...base, color: 'dpv:FA', calMin: undefined, calMax: 0.5 }, { groupNames: [] });
  assert.equal('calMin' in half, false); assert.equal(half.calMax, 0.5);
});

test('ungroupedGroup collects the streamlines that belong to no group', () => {
  const g = ungroupedGroup({ A: new Uint32Array([0, 2]), B: [3] }, 5);
  assert.equal(g.name, 'Other streamlines');
  assert.deepEqual(Array.from(g.ids), [1, 4]);
  assert.ok(g.ids instanceof Uint32Array);
  assert.equal(ungroupedGroup({ A: [0, 1] }, 2), null);
  assert.equal(ungroupedGroup({}, 3), null);
  assert.equal(ungroupedGroup(undefined, 3), null);
});

test('ungroupedGroup picks a name that is not taken', () => {
  assert.equal(ungroupedGroup({ 'Other streamlines': [0] }, 2).name, 'Other streamlines (2)');
  assert.equal(ungroupedGroup({ 'Other streamlines': [0], 'Other streamlines (2)': [1] }, 3).name, 'Other streamlines (3)');
});
