// White matter classification (neuro/wmc) bundles for the tract viewer.
// brainlife's warehouse hands its WMC viewer `window.config = { tracts, surfaces }`
// (tracts/tracts.json entries with a url each, and surfaces/*.vtk). The bundles
// are read here and written into one in-memory TRX with a group per bundle, so
// the tract viewer shows them with its group list, bundle colours and controls.

const fail = () => { throw new Error('Invalid tract coordinates: expected finite XYZ points or three equal coordinate arrays.'); };
const isMatrix = value => Array.isArray(value) && value.length > 0 &&
  value.every(row => Array.isArray(row) && row.every(v => typeof v === 'number' && Number.isFinite(v)));

// The bundle JSON's `coords`: per streamline either [[x...], [y...], [z...]] (axes) or
// [[x, y, z], ...] (points), possibly wrapped in MATLAB singleton arrays. A 3x3
// streamline is ambiguous: `coordinateLayout` (bundle or manifest) decides, else the
// other streamlines, else axes. Same rules as brainlife's tractview.
export function parseWmcBundle(json, manifestLayout) {
  let bundle = json && json.coords;
  if (!Array.isArray(bundle) || !bundle.length) fail();
  while (bundle.length === 1 && Array.isArray(bundle[0]) && !isMatrix(bundle[0])) bundle = bundle[0];
  const fibers = bundle.map(fiber => {
    while (Array.isArray(fiber) && fiber.length === 1 && !isMatrix(fiber)) fiber = fiber[0];
    if (!isMatrix(fiber)) fail();
    return fiber;
  });
  const explicit = json.coordinateLayout ?? manifestLayout;
  if (explicit !== undefined && explicit !== 'axes' && explicit !== 'points') fail();
  const inferredPoints = fibers.some(f => f.length !== 3 && f.every(row => row.length === 3));
  const inferredAxes = fibers.some(f => f.length === 3 && f[0].length !== 3);
  if (!explicit && inferredPoints && inferredAxes) fail();
  const points = explicit ? explicit === 'points' : inferredPoints;
  return fibers.map(fiber => {
    if (points) {
      if (fiber.length < 2 || !fiber.every(row => row.length === 3)) fail();
      return fiber.map(row => row.slice());
    }
    if (fiber.length !== 3 || fiber[0].length < 2 || !fiber.every(row => row.length === fiber[0].length)) fail();
    return fiber[0].map((x, i) => [x, fiber[1][i], fiber[2][i]]);
  });
}

// Manifest colours are RGB in 0..1; group colours are RGBA in 0..255.
export function wmcGroupColor(color) {
  if (!Array.isArray(color) || color.length !== 3 || !color.every(c => typeof c === 'number' && c >= 0 && c <= 1)) return undefined;
  return [...color.map(c => Math.round(c * 255)), 255];
}

// Like tractview, append the brainlife sign-in token unless the URL already has one.
export function withJwt(url, jwt) {
  if (!jwt || /[?&]at=/.test(url)) return url;
  return url + (url.includes('?') ? '&' : '?') + 'at=' + encodeURIComponent(jwt);
}

const groupFileName = name => name.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_');

let crcTable;
function crc32(bytes) {
  crcTable ??= Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  let crc = 0xffffffff;
  for (const b of bytes) crc = crcTable[(crc ^ b) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

// An uncompressed (stored) zip, which is all a TRX needs.
function zipStored(entries) {
  const encoder = new TextEncoder(), parts = [], central = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const nameBytes = encoder.encode(name), crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true);
    local.setUint32(14, crc, true); local.setUint32(18, data.length, true); local.setUint32(22, data.length, true);
    local.setUint16(26, nameBytes.length, true);
    const dir = new DataView(new ArrayBuffer(46));
    dir.setUint32(0, 0x02014b50, true); dir.setUint16(4, 20, true); dir.setUint16(6, 20, true);
    dir.setUint32(16, crc, true); dir.setUint32(20, data.length, true); dir.setUint32(24, data.length, true);
    dir.setUint16(28, nameBytes.length, true); dir.setUint32(42, offset, true);
    parts.push(new Uint8Array(local.buffer), nameBytes, data);
    central.push(new Uint8Array(dir.buffer), nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const centralSize = central.reduce((n, part) => n + part.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true);
  end.setUint32(12, centralSize, true); end.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((n, part) => n + part.length, 0));
  let at = 0;
  for (const part of all) { out.set(part, at); at += part.length; }
  return out;
}

// bundles: [{ name, streamlines: [[[x, y, z], ...], ...] }] -> TRX bytes, one group per bundle.
export function wmcTrx(bundles) {
  const offsets = [0], groups = [];
  let vertices = 0, streamlines = 0;
  for (const bundle of bundles) {
    const ids = [];
    for (const line of bundle.streamlines) { ids.push(streamlines++); vertices += line.length; offsets.push(vertices); }
    groups.push([bundle.name, ids]);
  }
  const positions = new Float32Array(vertices * 3);
  let at = 0;
  for (const bundle of bundles) for (const line of bundle.streamlines) for (const point of line) { positions.set(point, at); at += 3; }
  const header = {
    DIMENSIONS: [256, 256, 256],
    NB_STREAMLINES: streamlines,
    NB_VERTICES: vertices,
    VOXEL_TO_RASMM: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]],
  };
  const bytes = typed => new Uint8Array(typed.buffer, typed.byteOffset, typed.byteLength);
  return zipStored([
    ['header.json', new TextEncoder().encode(JSON.stringify(header))],
    ['positions.3.float32', bytes(positions)],
    ['offsets.uint32', bytes(Uint32Array.from(offsets))],
    ...groups.map(([name, ids]) => [`groups/${groupFileName(name)}.uint32`, bytes(Uint32Array.from(ids))]),
  ]);
}
