// Pure helpers behind the tract display controls.

// Golden-angle colours, by index (the same ones the tcks checklist uses).
export function groupPalette(names) {
  const out = {};
  names.forEach((name, index) => {
    const hue = index * 137.508 * Math.PI / 180;
    out[name] = [0, 2 * Math.PI / 3, 4 * Math.PI / 3].map(phase => Math.round(145 + 100 * Math.cos(hue + phase))).concat(255);
  });
  return out;
}

// Bundle colour shades each streamline within its group's colour: a per-streamline
// scalar holds the group index plus a stable offset in [0.15, 0.85], and a colormap
// with one band per group runs from a slightly darker to a slightly lighter version
// of that group's palette colour (256 entries shared by all groups).
export const BUNDLE_SHADE = 'bundle shade';
// One colour per group: the file's own (e.g. a WMC manifest) where given, else the palette.
export function bundlePalette(groupNames, groupColors = {}) {
  const palette = groupPalette(groupNames);
  return groupNames.map(name => groupColors?.[name] ?? palette[name]);
}

// Named after its colours, so files with different colours never share a colormap.
export function bundleColormapName(colors) {
  let hash = 2166136261;
  for (const value of colors.flat()) hash = Math.imul(hash ^ value, 16777619) >>> 0;
  return `Bundles${colors.length}x${hash.toString(36)}`;
}

export function bundleShadeValues(groups, groupNames, count) {
  const values = new Float32Array(count);
  groupNames.forEach((name, g) => {
    for (const id of groups[name] || []) {
      if (id >= count || values[id]) continue; // a streamline in several groups takes the first
      const hash = Math.imul(id + 1, 2654435761) >>> 0;
      values[id] = g + 0.15 + 0.7 * (hash / 4294967296);
    }
  });
  return values;
}

export function bundleShadeColormap(palette) {
  const count = palette.length;
  const R = [], G = [], B = [], I = [];
  for (let i = 0; i < 256; i++) {
    const v = i / 255 * count, g = Math.min(count - 1, Math.floor(v)), shade = 0.6 + 0.8 * (v - g);
    const [r, gr, b] = palette[g].map(c => Math.min(255, Math.round(c * shade)));
    R.push(r); G.push(gr); B.push(b); I.push(i);
  }
  return { R, G, B, I };
}

export function scalarChoices(trx) {
  return [
    ...Object.keys(trx?.dpv || {}).map(n => ({ value: `dpv:${n}`, label: `${n} (per point)` })),
    ...Object.keys(trx?.dps || {}).filter(n => n !== BUNDLE_SHADE).map(n => ({ value: `dps:${n}`, label: `${n} (per streamline)` })),
  ];
}

// state: { color, colormap, calMin, calMax, radius, stride, minLength, visibleGroups }
export function tractOptionsFor(state, { groupNames = [], fileColor, groupColors } = {}) {
  const hasGroups = groupNames.length > 0;
  const visible = state.visibleGroups || [];
  // With every group ticked no mask is needed (a mask would only ever drop streamlines).
  const everyGroup = hasGroups && groupNames.every(name => visible.includes(name));
  const options = {
    fiberRadius: state.radius, fiberSides: 7, decimation: state.stride, minLength: state.minLength,
    visibleGroups: hasGroups && !everyGroup ? visible : null,
    groupColors: null,
  };
  const color = state.color;
  if (color === 'local') options.colorBy = '';
  else if (color === 'global') options.colorBy = 'global';
  else if (color === 'fixed') { options.colorBy = 'fixed'; options.fixedColor = fileColor ?? [255, 255, 255, 255]; }
  else if (color === 'bundle') {
    if (hasGroups) Object.assign(options, { colorBy: `dps:${BUNDLE_SHADE}`, colormap: bundleColormapName(bundlePalette(groupNames, groupColors)), calMin: 0, calMax: groupNames.length });
    else { options.colorBy = 'fixed'; options.fixedColor = fileColor ?? [255, 255, 255, 255]; }
  } else {
    Object.assign(options, { colorBy: color, colormap: state.colormap });
    // An empty box sends no key: NiiVue auto-ranges only when the range is 0 or absent.
    if (state.calMin !== undefined) options.calMin = state.calMin;
    if (state.calMax !== undefined) options.calMax = state.calMax;
  }
  return options;
}

// TRX streamlines that belong to no group, as one more group, so a group list
// (which drives visibleGroups and groupColors) can still show them.
// Returns { name, ids } or null when the groups cover every streamline.
export function ungroupedGroup(groups, count) {
  const names = Object.keys(groups || {});
  if (!names.length) return null;
  const grouped = new Uint8Array(count);
  for (const name of names) for (const id of groups[name]) if (id < count) grouped[id] = 1;
  const ids = [];
  for (let i = 0; i < count; i++) if (!grouped[i]) ids.push(i);
  if (!ids.length) return null;
  let name = 'Other streamlines';
  for (let n = 2; Object.hasOwn(groups, name); n++) name = `Other streamlines (${n})`;
  return { name, ids: Uint32Array.from(ids) };
}
