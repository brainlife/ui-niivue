<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/brand/brainlife-mark-on-dark.svg">
    <img src=".github/brand/brainlife-mark-on-light.svg" alt="brainlife.io" width="140">
  </picture>
</p>

<h1 align="center">ui-niivue</h1>

<p align="center">
  See your brainlife.io data in the browser: volumes, masks, tractograms and fibre orientations, with NiiVue.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Status-active-brightgreen.svg" alt="Status: active">
  <a href="https://brainlife.io"><img src="https://img.shields.io/badge/brainlife.io-site-3b9fd0.svg" alt="brainlife.io"></a>
  <a href="https://brainlife.io/docs"><img src="https://img.shields.io/badge/Docs-brainlife.io%2Fdocs-005981.svg" alt="Documentation"></a>
  <a href="https://doi.org/10.1038/s41592-024-02237-2"><img src="https://img.shields.io/badge/DOI-10.1038%2Fs41592--024--02237--2-e57536.svg" alt="Nature Methods paper"></a>
</p>

## 🧠 At a glance

| | |
|---|---|
| 🧭 **What** | Static web viewer opened by brainlife.io for a dataset; the parent page sets `window.config` (datatype, URL, filename) and the viewer loads it |
| 🧠 **Datatypes** | NIfTI volumes (incl. `neuro/microscopy/nifti`), `neuro/mask` (nearest-neighbour), tractograms (`neuro/track/trx`, `trk`, `tck`, `neuro/tcks`), white matter classifications (`neuro/wmc`), `neuro/csd` (FOD glyph overlay) |
| 🧱 **Stack** | [NiiVue](https://github.com/niivue/niivue) `1.0.0-rc.238` (WebGL2) · plain ES modules bundled by `build.mjs` · Node test runner · Playwright |
| 🌐 **Served from** | The warehouse UI at `/ui/niivue/`, wrapped by `ui/src/datauis/nifti.vue` in [warehouse-next](https://github.com/brainlife/warehouse-next) |

## 🚀 Quick start

```bash
git clone https://github.com/brainlife/ui-niivue && cd ui-niivue
npm ci
npm run build          # regenerates the checked-in dist/index.js
npm start              # dev server (web-dev-server) with watch
npm test               # configuration tests (Node 18 or later)
npm run test:browser   # Playwright
```

Point the viewer at a file by setting `window.config` before `index.js` loads:

```js
window.config = {
  datatype: 'neuro/microscopy/nifti',
  path: 'https://dandiarchive.s3.amazonaws.com/blobs/ASSET_BLOB_ID',
  name: 'image.nii.gz',   // the filename identifies the format when the URL has no extension
};
```

Public remote URLs must allow browser CORS; never append brainlife tokens to public provider URLs.

## 📦 Deploying

Changing the npm dependency alone does not update the viewer: run `npm run build`, then deploy `index.html`, `index.js`, `dist/index.js`, `volume-config.js`, `mesh-loader.js`, `csd-mesh.js`, `csd-overlay.js`, `csd-glyphs.js`, `config-channel.js`, `tract-config.js`, `tract-controls.js`, `tract-viewer.js`, `wmc.js`, and the `assets/` folder (`brainlife-logo.svg`, `dm-sans-latin-wght-normal.woff2`, `DM-Sans-OFL.txt`) together. The warehouse wrapper must support any new datatype and pass the resolved URL.

<details>
<summary><b>🧭 CSD orientation overlay</b></summary>

For `datatype: 'neuro/csd'`, supply the URL and filename of an `lmax*.nii.gz` volume. The viewer uses its first coefficient volume as the grayscale background and displays orientation-coloured FOD glyphs on the three current slice planes. No separate T1 image or `response.txt` is required.

The overlay supports MRtrix3 real, even spherical harmonics (orders 2–14), using the coefficient ordering and phase in MRtrix3's `core/math/SH.h` and `core/math/legendre.h`. It does not convert legacy MRtrix 0.2 or other SH bases. Voxel positions use the NIfTI affine; FOD directions use scanner/world coordinates. Red, green and blue encode the absolute world X, Y and Z directions.

Glyphs are normalized independently for orientation inspection, not quantitative amplitude comparison. Negative lobes are clipped to zero. Voxels below 8% of the maximum zeroth coefficient are hidden. A bounded nearest-neighbour sampling grid keeps slice navigation responsive (about 500 samples per plane, or 125 for orders above 8). Use **CSD glyphs** to toggle the overlay and **Glyph size** to scale it.

</details>

## Tractography mode

These datatypes open the tract viewer: `neuro/track/trx`, `neuro/track/tck`,
`neuro/tcks`, `neuro/track/trk` and `neuro/track/zarr-vectors`. The last one
only shows a "Zarr Vectors support is coming" notice. The view starts as
slices plus 3D, and the View menu also offers 3D only, slices only, and single
axial, coronal or sagittal slices.

```js
window.config = {
  datatype: 'neuro/track/trx',
  files: [{
    url: 'https://example.org/bundles.trx',
    name: 'bundles.trx',
    size: 1288490188,                          // bytes, optional
    previewUrl: 'https://example.org/bundles-preview.trx', // optional
    streamlines: 2000000,                      // streamlines in the full file, optional
  }],
  background: { url: 'https://example.org/t1.nii.gz', name: 't1.nii.gz' }, // optional
  budgetBytes: 600 * 1024 * 1024,              // optional, this is the default
};
```

`files` is a list of `{url, name, size, previewUrl, streamlines}`. For `trx`,
`trk` and `tck` with `files`, only the first entry is loaded. `background` is an optional
grayscale volume shown under the tracts; if it fails to load, a notice appears
and the tracts still load. Legacy configs are still accepted: `meshes` is read
when `files` is absent, and `tckBudgetBytes` when `budgetBytes` is absent.
`neuro/tcks`, and `neuro/track/tck` without `files`, use the older checklist
of bundles (`meshes`): only the first bundle loads at start, and the others
load or unload as they are ticked.

### White matter classification (`neuro/wmc`)

The viewer also opens WMC data from the config brainlife's warehouse already
builds for its WMC viewer (`tractview.vue`): `{ tracts, surfaces }`, or any
config with `datatype: 'neuro/wmc'`.

```js
window.config = {
  tracts: [{ name: 'forcepsMinor', color: [0.81, 0.26, 0.0], url: '.../tracts/1.json' }],
  surfaces: [{ name: 'Left-Cerebral-White-Matter', color: { r: 245, g: 245, b: 245 }, url: '.../surfaces/2.vtk' }],
};
```

- Each bundle JSON holds `coords`, read with the same rules as tractview: axes
  or points layout, MATLAB singleton wrappers, and `coordinateLayout` on the
  bundle or its manifest entry for a 3x3 streamline.
- The bundles become one in-memory TRX with a group per bundle, so the group
  list, bundle colour (in each bundle's manifest colour), shading and all the
  controls work as for a TRX file. A bundle that cannot be read is named in the
  banner and the others still load.
- Surfaces (VTK) load as translucent meshes in their colour.
- As in tractview, the brainlife sign-in token (`localStorage.jwt`) is added to
  each URL that has none.

### Size budget

If `size` is unknown or at most `budgetBytes`, the file loads in full. If it is
larger and a `previewUrl` is given, the preview loads first and the banner
reads "Preview: N of M streamlines · Load full (size)", where N is the number of
streamlines in the preview and M is the file entry's `streamlines` (without it,
"Preview: N streamlines"). The **Load full**
button (with a confirmation) replaces it with the whole file; if the full load
fails, the preview stays. If it is larger and there is no preview, the viewer
asks before loading, and shows a notice if you decline.

### Receiving the config

If the parent page's `window.config` can be read (same origin), it is used;
otherwise the viewer's own `window.config`, if set. A
viewer that is not in an iframe with no config falls back to the debug volume at
once. Inside an iframe, the viewer posts `{type: 'niivue-ready'}` to its parent
and waits up to 10 seconds for one `{type: 'niivue-config', config}` message,
then falls back to the debug volume. The message must come from the parent
window, and is accepted only from the same origin (never the opaque `null`),
`https://brainlife.io` and its subdomains, and `http://localhost` or
`http://127.0.0.1` with an explicit port. A host on another origin does:

```js
const frame = document.querySelector('iframe');
window.addEventListener('message', event => {
  if (event.source !== frame.contentWindow || event.data?.type !== 'niivue-ready') return;
  frame.contentWindow.postMessage({ type: 'niivue-config', config }, '*');
});
```

The host itself must be on an allowed origin for the viewer to accept it.

### Controls

The header groups the controls in three boxes.

- **View**: **Show** picks 3D only, slices plus 3D, slices only, or one slice
  plane; **Layout** and **Equal size** arrange the panels; **Screenshot** saves
  the view as `tracts.png`.
- **Tracts**:
  - **Colour**: global direction, local direction, bundle colour (each TRX
    group, or each file, in its own colour; within a TRX group each streamline
    gets a slightly lighter or darker shade of the group colour), fixed colour, or any per-point or
    per-streamline scalar stored in the TRX file. For scalars, **Colormap** and
    **Min**/**Max** set the mapping; the range is filled from the data.
  - **Thickness** (mm, default 0.5) is the tube radius; tubes have 7 sides so
    they look round and shaded in 3D. **Stride** draws every Nth streamline.
    **Min length** (mm) hides shorter streamlines. **Opacity** is a slider.
  - **Groups**: a TRX file with groups gets a side list to show or hide each
    one, with Show all and Hide all. Streamlines that belong to no group are
    listed as one more group, "Other streamlines".
- **3D brain** (shown only with a `background` volume, since clip planes cut
  the volume and not the tracts): **Cut away** starts on, so the 3D view shows
  the tracts inside the brain. It removes what lies left of **X**, behind **Y**
  and above **Z**; Y starts fully forward, so the cut first takes the upper
  quarter of the hemisphere facing the camera.

In the 3D panel, drag to rotate and use the mouse wheel (or a trackpad scroll)
to zoom; the wheel never moves the cut, which follows the X, Y and Z sliders.

The Tracts and 3D brain boxes appear only for tract datatypes.

## ⬆️ NiiVue 1.0 migration notes

Pinned to `@niivue/niivue` `1.0.0-rc.238` and `@niivue/nv-ext-tile`
`1.0.0-rc.147` (the OME-Zarr loader, `loadOmeZarrVolumes`, now lives there and
is re-exported from `dist/index.js`), using WebGL2. Run `npm ci` and
`npm run build` to regenerate the checked-in `dist/index.js`; changing only the
npm dependency does not update the deployed viewer. The build bundles bare
imports and dynamic codecs for the static Warehouse `/ui/niivue/` host.

The page uses brainlife-lite's look: the DM Sans font (bundled from
`@fontsource-variable/dm-sans`, SIL Open Font License, see
`assets/DM-Sans-OFL.txt`), its primary colour `#3d6a92` and light, rounded
controls. A small badge in the bottom-right corner of the viewer links to
brainlife.io and says "powered by NiiVue".
Warehouse-next's existing `window.config` contract remains compatible.

NiiVue tessellates tracts as tubes, by default 0.5 mm in radius with seven
sides (round and shaded in 3D); a legacy `neuro/tcks` load still auto-loads only
the first bundle. Large tractograms need memory
validation before production rollout. The old dither control is replaced by
stride (every Nth streamline); color minimum now controls scalar color mapping.
The former rc.16 TCK fencepost repair was removed: rc.238 keeps the first
streamline (covered by a browser test).

## 🔗 Related repositories

| Repository | Role |
|---|---|
| [warehouse-next](https://github.com/brainlife/warehouse-next) | Hosts the viewer and passes it `window.config` |
| [brainlife-lite](https://github.com/brainlife/brainlife-lite) | Web app with its own embedded NiiVue viewer |
| [ui-tractview](https://github.com/brainlife/ui-tractview) | Earlier tract viewer |

## 📚 Citing

If you use brainlife.io in your work, please cite:

> Hayashi S, Caron BA, Heinsfeld AS, et al. brainlife.io: a decentralized and open-source cloud platform to support neuroscience research. *Nature Methods* 21:809–813 (2024). [doi:10.1038/s41592-024-02237-2](https://doi.org/10.1038/s41592-024-02237-2)

## 💰 Funding

brainlife.io is developed by the Pestilli Lab at The University of Texas at Austin and is publicly funded; acknowledging that support helps keep it running.

<details>
<summary>Grants (verified list, from <a href="https://github.com/brainlife/ezbids/blob/master/CREDITS.md#funding">ezbids CREDITS.md</a>)</summary>

| Funder | Award | Title |
|---|---|---|
| NIH NINDS | [U24NS140384](https://reporter.nih.gov/project-details/U24NS140384) | BRAIN CONNECTS: The Axonal Projectome EXchange (APEX) |
| NIH NIMH | [R01MH126699](https://reporter.nih.gov/project-details/R01MH126699) | Community-driven development of BIDS |
| NIH NIBIB | [R01EB030896](https://reporter.nih.gov/project-details/R01EB030896) | CRCNS US-France: open science and cloud computing of MEEG |
| NIH NIBIB | [R01EB029272](https://reporter.nih.gov/project-details/R01EB029272) | CRCNS US-France: lowering the barrier of entry to network neuroscience |
| NSF | [BCS-1636893](https://www.nsf.gov/awardsearch/showAward?AWD_ID=1636893), [2148729](https://www.nsf.gov/awardsearch/showAward?AWD_ID=2148729) | BD Spokes: Advanced Computational Neuroscience Network |
| NSF | [BCS-1734853](https://www.nsf.gov/awardsearch/showAward?AWD_ID=1734853), [2203524](https://www.nsf.gov/awardsearch/showAward?AWD_ID=2203524) | NCS-FO: Connectome mapping algorithms |
| NSF | [IIS-1912270](https://www.nsf.gov/awardsearch/showAward?AWD_ID=1912270), [2148700](https://www.nsf.gov/awardsearch/showAward?AWD_ID=2148700) | CRCNS US-German: DataLad |
| NSF | [ACI-1916518](https://www.nsf.gov/awardsearch/showAward?AWD_ID=1916518) | BD Hubs: Midwest Big Data Hub |
| Wellcome Trust | [226486](https://grantnav.threesixtygiving.org/grant/360G-Wellcome-226486_Z_22_Z) | Developing an international governance framework to advance global brain and mental health data equity and innovation |

</details>

## 🤝 Contributing

Issues and pull requests are welcome in this repository. For help using brainlife.io, see the [documentation](https://brainlife.io/docs).

## ⚖️ License

This repository does not include a license file yet.

<p align="center"><sub>brainlife.io · Brain data across scales. One place to analyze, share and publish it. · The University of Texas at Austin</sub></p>
