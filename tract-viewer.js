import { DEFAULT_BUDGET_BYTES, formatSize, planLoad, tractFiles } from "./tract-config.js";
import { parseWmcBundle, wmcGroupColor, wmcTrx, withJwt } from "./wmc.js";
import { BUNDLE_SHADE, bundleColormapName, bundlePalette, bundleShadeColormap, bundleShadeValues, scalarChoices, tractOptionsFor, ungroupedGroup } from "./tract-controls.js";

function ensureBanner() {
  let banner = document.getElementById("tractBanner");
  if (!banner) {
    banner = document.createElement("div");
    banner.id = "tractBanner";
    banner.setAttribute("role", "status");
    document.body.prepend(banner);
  }
  return banner;
}

// One banner, one line per message, so a budget note never erases a background failure.
function bannerLine(key) {
  const banner = ensureBanner();
  let line = banner.querySelector(`[data-line="${key}"]`);
  if (!line) {
    line = document.createElement("div");
    line.dataset.line = key;
    banner.append(line);
  }
  return line;
}

// A card over the canvas while tracts load. NiiVue's own "No image loaded" is
// cleared meanwhile, so an empty canvas does not read as an error.
let placeholderText = null;
function showLoading(nv, text, done, total) {
  if (placeholderText === null) { placeholderText = nv.placeholderText ?? ""; nv.placeholderText = ""; }
  document.getElementById("loadingText").textContent = text;
  const progress = document.getElementById("loadingProgress");
  progress.hidden = total == null;
  if (total != null) { progress.max = total; progress.value = done; }
  document.getElementById("loadingOverlay").hidden = false;
}
function hideLoading(nv) {
  document.getElementById("loadingOverlay").hidden = true;
  if (placeholderText !== null) { nv.placeholderText = placeholderText; placeholderText = null; }
}

// WMC (neuro/wmc): read each bundle JSON, show them as one TRX with a group per
// bundle in its manifest colour, then add the optional surfaces, translucent.
export async function startWmcViewer(nv, meshLoader, config) {
  try { await loadWmc(nv, meshLoader, config); }
  finally { hideLoading(nv); }
}

async function loadWmc(nv, meshLoader, config) {
  let jwt = null;
  try { jwt = localStorage.getItem("jwt"); } catch { /* storage blocked: public data only */ }
  const entries = Array.isArray(config.tracts) ? config.tracts : config.tracts ? [config.tracts] : [];
  const bundles = [], failed = [], groupColors = {};
  for (const [i, entry] of entries.entries()) {
    showLoading(nv, `Loading bundles: ${i + 1} of ${entries.length}`, i, entries.length);
    const name = entry.name || entry.filename || `bundle ${i + 1}`;
    try {
      const response = await fetch(withJwt(entry.url, jwt));
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      bundles.push({ name, streamlines: parseWmcBundle(await response.json(), entry.coordinateLayout) });
      const color = wmcGroupColor(entry.color);
      if (color) groupColors[name] = color;
    } catch (error) {
      console.error(`Unable to load WMC bundle ${name}:`, error);
      failed.push(name);
    }
  }
  if (failed.length) bannerLine("wmc").textContent = `Could not load: ${failed.join(", ")}`;
  if (bundles.length) {
    const file = new File([wmcTrx(bundles)], "wmc.trx");
    await startTractViewer(nv, meshLoader, { datatype: "neuro/track/trx", files: [{ url: file, name: file.name, size: file.size }], groupColors, background: config.background, loadingText: "Drawing bundles" });
  }
  const surfaces = Array.isArray(config.surfaces) ? config.surfaces : config.surfaces ? [config.surfaces] : [];
  for (const surface of surfaces) {
    if (!surface?.url) continue;
    showLoading(nv, "Loading brain surface");
    const { r = 245, g = 245, b = 245 } = surface.color || {};
    try {
      await meshLoader.add({ url: withJwt(surface.url, jwt), name: surface.name || surface.filename, color: [r / 255, g / 255, b / 255, 1], opacity: 0.25 });
    } catch (error) {
      console.error("Unable to load surface:", error);
    }
  }
}

export async function startTractViewer(nv, meshLoader, config) {
  showLoading(nv, config.loadingText || "Loading tracts");
  try { await loadTracts(nv, meshLoader, config); }
  finally { hideLoading(nv); }
}

async function loadTracts(nv, meshLoader, config) {
  const files = tractFiles(config);
  if (config.datatype === "neuro/track/zarr-vectors") {
    bannerLine("zarr").textContent = "Zarr Vectors support is coming";
    return;
  }
  const viewControls = setupViewControls(nv);
  if (config.background?.url) {
    try {
      await nv.loadVolumes([{ url: config.background.url, name: config.background.name, colormap: "gray" }]);
      viewControls.openUp();
    } catch (error) {
      console.error("Unable to load background image:", error);
      bannerLine("background").textContent = "Background image could not be loaded";
    }
  }
  const legacy = config.datatype === "neuro/tcks" || (config.datatype === "neuro/track/tck" && !config.files);
  if (legacy) {
    // nifti.vue enumerates every .tck file and passes a colored mesh per file.
    // We do NOT load them all at once - a full tractogram can be several GB.
    // A selectable list lazily loads/unloads each bundle on demand.
    await setupTractSelector(nv, meshLoader, files, createTractControls(nv), config.groupColors);
    return;
  }
  const controls = createTractControls(nv);
  const file = files[0];
  if (!file) return;
  const budget = config.budgetBytes ?? config.tckBudgetBytes ?? DEFAULT_BUDGET_BYTES;
  const plan = planLoad(file, budget);
  const load = async url => {
    const tractOptions = controls.loadOptions();
    const mesh = await meshLoader.add({ url, name: file.name, tractOptions });
    await controls.register(mesh, { loadedWith: tractOptions, groupColors: config.groupColors });
    return mesh;
  };
  const line = bannerLine("budget");
  if (plan === "ask") {
    hideLoading(nv);
    if (!confirm(`${file.name} is ${formatSize(file.size)}, over the ${formatSize(budget)} limit. Load it anyway?`)) {
      line.textContent = `Not loaded: ${formatSize(file.size)} is over the ${formatSize(budget)} limit`;
      return;
    }
    showLoading(nv, config.loadingText || "Loading tracts");
  }
  if (plan !== "preview") {
    await load(file.url);
    return;
  }
  let preview = await load(file.previewUrl);
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = `Load full (${formatSize(file.size)})`;
  const label = previewLabel(preview.trx ? preview.trx.offsets.length - 1 : 0, file.streamlines);
  line.replaceChildren(`${label} \u00b7 `, button);
  button.addEventListener("click", async () => {
    if (!confirm(`Load the full tractogram (${formatSize(file.size)})? It may use a lot of memory.`)) return;
    button.disabled = true;
    try {
      const full = await load(file.url);
      controls.unregister(preview);
      await meshLoader.remove(preview);
      preview = full;
      line.replaceChildren();
    } catch (error) {
      console.error("Unable to load the full tractogram:", error);
      button.disabled = false;
      line.replaceChildren(`${label} \u00b7 full file could not be loaded \u00b7 `, button);
    }
  });
}

// "Preview: N of M streamlines"; M only when the host gave the full count.
function previewLabel(shown, total) {
  if (total != null) return `Preview: ${shown} of ${total} streamlines`;
  return `Preview: ${shown} streamline${shown === 1 ? "" : "s"}`;
}

// Build a checklist of tract bundles and load/unload them on demand so the
// browser only ever holds the geometry the user has selected. Works for any
// storage backend (osiris/local staged task, s3fs, or pub) because each bundle
// is just a URL fetched when toggled on.
async function setupTractSelector(nv1, meshLoader, meshes, controls, groupColors) {
  meshes = meshes.map((spec, index) => {
    const hue = index * 137.508 * Math.PI / 180;
    const color = [0, 2 * Math.PI / 3, 4 * Math.PI / 3].map(phase => Math.round(145 + 100 * Math.cos(hue + phase)));
    return { ...spec, rgba255: meshes.length > 1 ? spec.rgba255 || [...color, 255] : undefined };
  });
  // Build (or reuse) the selector UI. We create it in JS rather than relying on
  // markup in index.html so a stale/cached index.html can never make us fall
  // back to loading every tract at once (which OOMs and crashes the tab for
  // multi-GB tractograms).
  const ui = ensureTractPanel();
  const panel = ui.panel, list = ui.list, summary = ui.summary;
  panel.style.display = "block";

  // Map source URLs to mesh objects; indices change whenever a mesh is removed.
  const loaded = new Map();        // meshSpec.url -> mesh
  const inflight = new Set();       // urls currently loading (prevents double clicks)
  const fmtSize = formatSize;

  // Auto-load ONLY the first tract to keep initial memory use minimal; the user
  // selects any additional tracts on demand. This applies to every launch point
  // (publications, direct s3fs, and staged tasks) since they all route here.
  const autoload = new Set();
  if (meshes.length > 0) autoload.add(meshes[0].url);

  function rgbaToCss(c) {
    if (!c) return "#888";
    return `rgb(${c[0]},${c[1]},${c[2]})`;
  }

  async function loadOne(spec) {
    if (loaded.has(spec.url) || inflight.has(spec.url)) return;
    inflight.add(spec.url);
    try {
      // "bundle" colour means each file in its own colour; a lone file is not recoloured.
      const look = { fileColor: spec.rgba255, defaultColor: meshes.length > 1 ? "bundle" : "global" };
      const tractOptions = controls.loadOptions(look);
      const added = await meshLoader.add({ url: spec.url, name: spec.name, tractOptions });
      // Clear/uncheck during a fetch must also remove the eventual result.
      if (!spec._checkbox.checked) {
        await meshLoader.remove(added);
        return;
      }
      loaded.set(spec.url, added);
      await controls.register(added, { ...look, loadedWith: tractOptions, groupColors });
    } catch (err) {
      console.error("Error loading tract", spec.name, err);
      if (spec._checkbox) spec._checkbox.checked = false;
    } finally {
      inflight.delete(spec.url);
      updateSummary();
    }
  }

  async function unloadOne(spec) {
    const mesh = loaded.get(spec.url);
    if (!mesh) return;
    loaded.delete(spec.url);
    controls.unregister(mesh);
    try { await meshLoader.remove(mesh); }
    catch (error) { console.error("Unable to remove tract:", error); }
    updateSummary();
  }

  function updateSummary() {
    if (!summary) return;
    let bytes = 0;
    for (const m of meshes) if (loaded.has(m.url)) bytes += (m.size || 0);
    summary.textContent = `${loaded.size} / ${meshes.length} tracts loaded` +
      (bytes ? ` (~${fmtSize(bytes)})` : "");
  }

  // build the checklist rows
  meshes.forEach(spec => {
    const row = document.createElement("label");
    row.className = "tract-row";

    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = autoload.has(spec.url);
    cb.onchange = () => cb.checked ? loadOne(spec) : unloadOne(spec);

    const swatch = document.createElement("span");
    swatch.className = "tract-swatch";
    swatch.style.background = rgbaToCss(spec.rgba255);

    const label = document.createElement("span");
    label.className = "tract-name";
    label.textContent = spec.name;

    const size = document.createElement("span");
    size.className = "tract-size";
    size.textContent = fmtSize(spec.size);

    row.append(cb, swatch, label, size);
    list.appendChild(row);

    spec._checkbox = cb;
  });

  // select-all / clear-all
  const selAll = ui.selectAll;
  const clrAll = ui.clearAll;
  if (selAll) selAll.onclick = () => {
    if (meshes.length > 10 &&
        !confirm(`Load all ${meshes.length} tracts? This may use a lot of memory and could crash the tab for large tractograms.`)) return;
    meshes.forEach(spec => { if (!loaded.has(spec.url)) { spec._checkbox.checked = true; loadOne(spec); } });
  };
  if (clrAll) clrAll.onclick = () =>
    meshes.forEach(spec => { spec._checkbox.checked = false; void unloadOne(spec); });

  updateSummary();
  // Wait for the initial bundles so the loading card stays up until they finish.
  // Load sequentially to avoid concurrent network / WebGL mesh uploads.
  for (const spec of meshes) {
    if (autoload.has(spec.url)) await loadOne(spec);
  }
}

// Get the tract selector DOM, creating it if index.html doesn't provide it.
// Returns {panel, list, summary, selectAll, clearAll}. Building it here means we
// never depend on a redeployed/uncached index.html and never fall back to
// loading every tract at once.
function ensureTractPanel() {
  let panel = document.getElementById("tractPanel");
  if (!panel) {
    const host = document.getElementById("canvas-container") || document.body;
    if (getComputedStyle(host).position === "static") host.style.position = "relative";

    panel = document.createElement("aside");
    panel.id = "tractPanel";
    Object.assign(panel.style, {
      display: "none", position: "absolute",
      top: "10px", left: "10px", width: "250px", maxHeight: "calc(100% - 20px)", overflowY: "auto",
      background: "rgba(255,255,255,0.96)", border: "1px solid #e2e8f0", borderRadius: "10px",
      boxShadow: "0 4px 16px rgba(0,0,0,0.25)", boxSizing: "border-box", padding: "10px",
      font: '400 12px/1.4 "DM Sans Variable", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
      color: "#2d3748", zIndex: "10",
    });

    const h = document.createElement("h4");
    h.textContent = "Tracts";
    Object.assign(h.style, { margin: "0 0 8px", fontSize: "13px", fontWeight: "500" });

    const actions = document.createElement("div");
    Object.assign(actions.style, { display: "flex", gap: "6px", marginBottom: "8px" });
    const selectAll = document.createElement("button");
    selectAll.id = "tractSelectAll"; selectAll.type = "button"; selectAll.textContent = "Select all";
    const clearAll = document.createElement("button");
    clearAll.id = "tractClearAll"; clearAll.type = "button"; clearAll.textContent = "Clear all";
    [selectAll, clearAll].forEach(b => Object.assign(b.style, {
      flex: "1", height: "26px", border: "0", borderRadius: "6px", cursor: "pointer", font: "inherit",
      fontSize: "11px", fontWeight: "500", background: "rgba(61,106,146,0.12)", color: "#3d6a92",
    }));
    actions.append(selectAll, clearAll);

    const summary = document.createElement("div");
    summary.id = "tractSummary";
    Object.assign(summary.style, { color: "#718096", marginBottom: "6px", fontSize: "11px" });

    const list = document.createElement("div");
    list.id = "tractList";

    panel.append(h, actions, summary, list);
    host.appendChild(panel);

    injectTractStyles();
    return { panel, list, summary, selectAll, clearAll };
  }
  injectTractStyles();
  return {
    panel,
    list: document.getElementById("tractList") || panel,
    summary: document.getElementById("tractSummary"),
    selectAll: document.getElementById("tractSelectAll"),
    clearAll: document.getElementById("tractClearAll"),
  };
}

// Inject the row styles once (only needed when the panel was built in JS and
// index.html lacks the matching CSS).
function injectTractStyles() {
  if (document.getElementById("tractSelectorStyles")) return;
  const style = document.createElement("style");
  style.id = "tractSelectorStyles";
  style.textContent = `
    .tract-row { display:flex; align-items:center; gap:8px; padding:4px 6px; border-radius:6px; cursor:pointer; }
    .tract-row:hover { background:#f7fafc; }
    .tract-row input[type="checkbox"] { width:14px; height:14px; margin:0; accent-color:#3d6a92; cursor:pointer; }
    .tract-swatch { display:inline-block; width:10px; height:10px; border-radius:50%; flex:0 0 auto; }
    .tract-name { flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .tract-size { color:#718096; font-variant-numeric:tabular-nums; flex:0 0 auto; }
  `;
  document.head.appendChild(style);
}

// Clip and screenshot. Clip planes cut the background volume, not the tracts, so Clip is
// shown only once a background loads (openUp). It is a cutaway: it removes what lies left of
// X, behind Y and above Z, so the 3D view shows the tracts inside the brain. Y starts fully
// forward, so by default the cut runs front to back over the upper quarter facing the camera.
// A depth of 2 lies outside the volume, which disables a plane.
function setupViewControls(nv) {
  const clipCheck = byId("clipCheck");
  const [clipX, clipY, clipZ] = ["clipX", "clipY", "clipZ"].map(byId);
  for (const id of ["tractControls", "screenshotBtn"]) byId(id).hidden = false;
  const applyClip = () => {
    nv.isClipPlaneCutaway = clipCheck.checked;
    if (!clipCheck.checked) return nv.setClipPlanes([[2, 0, 0]]);
    nv.setClipPlanes([[Number(clipX.value), 90, 0], [0 - Number(clipZ.value), 0, -90], [Number(clipY.value), 180, 0]]);
  };
  for (const slider of [clipX, clipY, clipZ]) slider.addEventListener("input", applyClip);
  clipCheck.addEventListener("change", applyClip);
  byId("screenshotBtn").addEventListener("click", () => nv.saveBitmap("tracts.png"));
  // Over the 3D tile NiiVue's wheel moves an active clip plane instead of zooming,
  // and the cutaway always has one, so the wheel zooms the 3D view here and the cut
  // stays with the X/Y/Z sliders. Capture on the container runs before NiiVue's
  // listener on the canvas.
  byId("canvas-container").addEventListener("wheel", event => {
    const px = nv.clientToCanvas(event.clientX, event.clientY);
    if (!px || !nv.hitTest(px[0], px[1])?.isRender) return;
    event.preventDefault();
    event.stopPropagation();
    const step = Math.exp(-Math.max(-300, Math.min(300, event.deltaY)) * 0.0008);
    nv.scaleMultiplier = Math.max(0.3, Math.min(10, nv.scaleMultiplier * step));
  }, { capture: true, passive: false });
  return {
    openUp() {
      byId("clipControls").hidden = false;
      nv.clipPlaneColor = [0, 0, 0, 0];
      clipCheck.checked = true;
      applyClip();
    },
  };
}

const byId = id => document.getElementById(id);
const round = value => Number(Number(value).toPrecision(6));

// Wires the header controls (and, for TRX files with groups, the group list) to
// every tract mesh that has been registered. Rebuilding a tract mesh
// (setTractOptions) is synchronous and slow for big files, so rebuilds run one
// at a time: a change marks every mesh as dirty and a single worker rebuilds
// dirty meshes from the control state current at that moment. Changes made
// while a file is still loading are seen when it registers.
function createTractControls(nv) {
  const registry = new Map();      // mesh -> { fileColor }
  const dirty = new Set();         // meshes waiting for a rebuild
  let worker = null;               // the running rebuild loop, if any
  let touched = false;             // the user has chosen a colour mode
  let groups = null;               // { names, checks } for the single TRX file's group list

  const numberOrUndefined = id => { const v = byId(id).value; return v === "" ? undefined : Number(v); };
  function state() {
    return {
      color: byId("fiberColor").value,
      colormap: byId("fiberColormap").value,
      calMin: numberOrUndefined("fiberCalMin"),
      calMax: numberOrUndefined("fiberCalMax"),
      radius: Number(byId("fiberRadius").value) || 0.5,
      stride: Number(byId("fiberDecimation").value) || 1,
      minLength: Number(byId("fiberMinLength").value) || 0,
      visibleGroups: groups ? groups.names.filter((name, i) => groups.checks[i].checked) : [],
    };
  }
  const opacity = () => Number(byId("fiberOpacity").value);
  const groupNamesOf = mesh => Object.keys(mesh.trx?.groups || {});
  const optionsFor = mesh => tractOptionsFor(state(), { groupNames: groupNamesOf(mesh), fileColor: registry.get(mesh)?.fileColor, groupColors: registry.get(mesh)?.groupColors });
  const allHidden = mesh => groupNamesOf(mesh).length > 0 && state().visibleGroups.length === 0;

  async function applyTo(mesh) {
    if (nv.meshes.indexOf(mesh) < 0 || !registry.has(mesh)) return;
    const hidden = allHidden(mesh);
    // A hidden mesh is not rebuilt; showing it again rebuilds it from the then-current controls.
    if (!hidden) await nv.setTractOptions(nv.meshes.indexOf(mesh), optionsFor(mesh));
    // Indices shift when a mesh is removed during the await above; resolve again.
    const latest = nv.meshes.indexOf(mesh);
    if (latest < 0) return;
    await nv.setMesh(latest, { opacity: opacity(), visible: !hidden });
  }
  async function drain() {
    await null;   // let the caller store `worker` before the loop can finish
    try {
      while (dirty.size) {
        const [mesh] = dirty;
        dirty.delete(mesh);
        try { await applyTo(mesh); }
        catch (error) { console.error("Unable to update tracts:", error); }
      }
    } finally { worker = null; }
  }
  function schedule(meshes) {
    for (const mesh of meshes) dirty.add(mesh);
    if (!worker) worker = drain();
    return worker;
  }
  const apply = () => schedule(registry.keys());

  // Opacity needs no rebuild.
  function applyOpacity() {
    for (const mesh of registry.keys()) {
      const index = nv.meshes.indexOf(mesh);
      if (index >= 0) nv.setMesh(index, { opacity: opacity() }).catch(error => console.error("Unable to update tracts:", error));
    }
  }

  function scalarMeta(value) {
    const [kind, name] = [value.slice(0, 3), value.slice(4)];
    for (const mesh of registry.keys()) {
      const meta = mesh.trx?.[kind + "Meta"]?.[name];
      if (meta) return meta;
    }
  }
  function prefillRange() {
    const meta = scalarMeta(byId("fiberColor").value);
    if (!meta) return;
    byId("fiberCalMin").value = round(meta.globalMin);
    byId("fiberCalMax").value = round(meta.globalMax);
  }

  function refreshChoices() {
    const select = byId("fiberColor");
    const wanted = select.value;
    for (const option of [...select.options]) if (/^dp[vs]:/.test(option.value)) option.remove();
    const seen = new Set();
    for (const mesh of registry.keys()) for (const choice of scalarChoices(mesh.trx)) {
      if (seen.has(choice.value)) continue;
      seen.add(choice.value);
      select.add(new Option(choice.label, choice.value));
    }
    select.value = [...select.options].some(o => o.value === wanted) ? wanted : "global";
    showScalarControls();
  }
  // Colormap, Min and Max apply only when colouring by a per-point or per-streamline value.
  function showScalarControls() {
    byId("scalarControls").hidden = !/^dp[vs]:/.test(byId("fiberColor").value);
  }

  function buildGroupList(mesh) {
    const names = groupNamesOf(mesh);
    if (!names.length || groups) return;
    const ui = ensureTractPanel();
    const colors = bundlePalette(names, registry.get(mesh)?.groupColors);
    const palette = Object.fromEntries(names.map((name, i) => [name, colors[i]]));
    ui.panel.style.display = "block";
    const heading = ui.panel.querySelector("h4");
    if (heading) heading.textContent = "Groups";
    ui.selectAll.textContent = "Show all";
    ui.clearAll.textContent = "Hide all";
    const checks = names.map(name => {
      const row = document.createElement("label");
      row.className = "tract-row";
      const cb = document.createElement("input");
      cb.type = "checkbox"; cb.checked = true;
      cb.onchange = () => { touched = true; apply(); };
      const swatch = document.createElement("span");
      swatch.className = "tract-swatch";
      swatch.style.background = `rgb(${palette[name].slice(0, 3).join(",")})`;
      const label = document.createElement("span");
      label.className = "tract-name"; label.textContent = name;
      const count = document.createElement("span");
      count.className = "tract-size"; count.textContent = String(mesh.trx.groups[name].length);
      row.append(cb, swatch, label, count);
      ui.list.appendChild(row);
      return cb;
    });
    groups = { names, checks };
    if (ui.summary) ui.summary.textContent = `${names.length} groups`;
    const setAll = value => () => { checks.forEach(cb => { cb.checked = value; }); touched = true; apply(); };
    ui.selectAll.onclick = setAll(true);
    ui.clearAll.onclick = setAll(false);
  }

  function useDefaultColor(defaultColor) {
    if (!touched && defaultColor) byId("fiberColor").value = defaultColor;
    showScalarControls();
  }
  // Tract options for addMesh, so a file is built once with the current controls.
  // Groups are unknown until the file is read; register() rebuilds if they matter.
  function loadOptions({ fileColor, defaultColor } = {}) {
    useDefaultColor(defaultColor);
    return tractOptionsFor(state(), { fileColor });
  }

  async function register(mesh, { fileColor, defaultColor, loadedWith, groupColors } = {}) {
    // NiiVue's group mask drops streamlines in no group; give them a group of their own.
    const extra = mesh.trx && ungroupedGroup(mesh.trx.groups, mesh.trx.offsets.length - 1);
    if (extra) mesh.trx.groups[extra.name] = extra.ids;
    // Bundle colour shades each streamline within its group's colour (tract-controls.js).
    const names = groupNamesOf(mesh);
    if (names.length) {
      mesh.trx.dps[BUNDLE_SHADE] = bundleShadeValues(mesh.trx.groups, names, mesh.trx.offsets.length - 1);
      const colors = bundlePalette(names, groupColors);
      if (!nv.colormaps.includes(bundleColormapName(colors))) nv.addColormap(bundleColormapName(colors), bundleShadeColormap(colors));
    }
    registry.set(mesh, { fileColor, groupColors });
    refreshChoices();
    const hasGroups = groupNamesOf(mesh).length > 0;
    useDefaultColor(defaultColor || (hasGroups ? "bundle" : "global"));
    buildGroupList(mesh);
    prefillRange();
    // Rebuild only when the options differ from those the file was built with:
    // it has groups, or the controls changed while it loaded.
    const stale = !loadedWith || allHidden(mesh) || JSON.stringify(optionsFor(mesh)) !== JSON.stringify(loadedWith);
    if (stale) return schedule([mesh]);
    const index = nv.meshes.indexOf(mesh);
    if (index >= 0) await nv.setMesh(index, { opacity: opacity(), visible: true });
  }
  function unregister(mesh) { registry.delete(mesh); dirty.delete(mesh); }

  byId("fiberColor").addEventListener("change", () => { touched = true; showScalarControls(); prefillRange(); apply(); });
  for (const id of ["fiberRadius", "fiberDecimation", "fiberMinLength", "fiberColormap", "fiberCalMin", "fiberCalMax"])
    byId(id).addEventListener("change", apply);
  byId("fiberOpacity").addEventListener("input", applyOpacity);
  byId("fiberOpacity").addEventListener("change", applyOpacity);

  return { register, unregister, apply, loadOptions };
}
