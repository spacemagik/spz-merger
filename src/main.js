import * as THREE from "three";
import { TransformControls } from "three/examples/jsm/controls/TransformControls.js";
import { SparkRenderer, SplatMesh } from "@sparkjsdev/spark";

// ---------------------------------------------------------------------------
// Scene / renderer
// ---------------------------------------------------------------------------
const viewport = document.getElementById("viewport");
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x05070b);

const camera = new THREE.PerspectiveCamera(50, 1, 0.01, 5000);
camera.position.set(0, 0, 4);

const renderer = new THREE.WebGLRenderer({ antialias: false });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
// Insert the canvas as the FIRST child so the overlay/HUD (later siblings)
// paint on top of it; otherwise the empty-state hint is hidden behind black.
viewport.insertBefore(renderer.domElement, viewport.firstChild);

const spark = new SparkRenderer({ renderer });
scene.add(spark);

// If the GPU runs out of memory (e.g. two very large worlds at once) the WebGL
// context is lost and the screen goes black. Surface it instead of failing
// silently, and try to recover.
renderer.domElement.addEventListener(
  "webglcontextlost",
  (e) => {
    e.preventDefault();
    showContextLost(true);
  },
  false,
);
renderer.domElement.addEventListener(
  "webglcontextrestored",
  () => showContextLost(false),
  false,
);
function showContextLost(lost) {
  let el = document.getElementById("ctxLost");
  if (!el) {
    el = document.createElement("div");
    el.id = "ctxLost";
    el.style.cssText =
      "position:absolute;inset:0;display:grid;place-items:center;text-align:center;" +
      "padding:24px;color:#ffd2d2;background:rgba(20,0,0,.55);z-index:6;font:14px/1.5 system-ui";
    el.innerHTML =
      "<div><b>The GPU ran out of memory and the view was reset.</b><br>" +
      "Two full-resolution worlds may be too heavy to show at once. " +
      "Try hiding one world (the eye toggle), lowering <b>Detail</b>, then reload.</div>";
    viewport.appendChild(el);
  }
  el.style.display = lost ? "grid" : "none";
}

// All splats live under `world`, whose quaternion sets the viewing orientation.
// Because export reads each mesh's matrixWorld, what you see is what you export.
const world = new THREE.Group();
scene.add(world);

const ORIENTATIONS = {
  opencv: new THREE.Quaternion(1, 0, 0, 0),
  opengl: new THREE.Quaternion(0, 0, 0, 1),
  zup: new THREE.Quaternion(-1, 0, 0, 1).normalize(),
};
// World orientation = preset base * fine "level" tilt (degrees). The fine tilt
// straightens a capture whose horizon is baked in a few degrees off, and since
// export reads matrixWorld, the correction is baked into the exported .spz.
const orient = { preset: "opengl", tx: 0, ty: 0, tz: 0 };
const _baseQ = new THREE.Quaternion();
const _tiltQ = new THREE.Quaternion();
const _tiltE = new THREE.Euler();
function applyWorldOrientation() {
  _baseQ.copy(ORIENTATIONS[orient.preset] || ORIENTATIONS.opengl);
  const d = Math.PI / 180;
  _tiltE.set(orient.tx * d, orient.ty * d, orient.tz * d, "XYZ");
  _tiltQ.setFromEuler(_tiltE);
  world.quaternion.copy(_tiltQ).multiply(_baseQ);
}
applyWorldOrientation();

// --- Ground reference grid (adapts to scene size; not exported) -------------
let gridHelper = null;
let gridVisible = true;
function updateGrid(box) {
  if (gridHelper) {
    scene.remove(gridHelper);
    gridHelper.geometry.dispose();
    gridHelper.material.dispose();
    gridHelper = null;
  }
  let size = 10;
  let pos = new THREE.Vector3(0, 0, 0);
  if (box && !box.isEmpty()) {
    const sx = box.max.x - box.min.x;
    const sz = box.max.z - box.min.z;
    size = Math.max(sx, sz, 1) * 1.6;
    const c = box.getCenter(new THREE.Vector3());
    pos.set(c.x, box.min.y, c.z);
  }
  const divisions = 24;
  gridHelper = new THREE.GridHelper(size, divisions, 0x5b8cff, 0x2a3140);
  gridHelper.material.transparent = true;
  gridHelper.material.opacity = 0.35;
  gridHelper.position.copy(pos);
  gridHelper.visible = gridVisible;
  scene.add(gridHelper);
}
updateGrid(null);

// --- Simple FPS-style controls (WASD move + drag to look, no roll) ----------
const clock = new THREE.Clock();
let gizmoDragging = false;
let fieldFocused = false;

const move = { f: false, b: false, l: false, r: false, u: false, d: false, fast: false };
let yaw = 0;
let pitch = 0;
let moveSpeed = 2; // units/sec, rescaled to scene in frameAll()
const LOOK_SENS = 0.0026;
const PITCH_LIMIT = Math.PI / 2 - 0.02;

function applyLook() {
  pitch = Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, pitch));
  camera.quaternion.setFromEuler(new THREE.Euler(pitch, yaw, 0, "YXZ"));
}
// Aim the camera at a world point using only yaw/pitch (so roll is always 0).
const _lookDir = new THREE.Vector3();
function lookAtTarget(target) {
  _lookDir.copy(target).sub(camera.position).normalize();
  if (_lookDir.lengthSq() < 1e-9) return;
  pitch = Math.asin(Math.max(-1, Math.min(1, _lookDir.y)));
  yaw = Math.atan2(-_lookDir.x, -_lookDir.z);
  applyLook();
}

// Drag to look (pointer events => works with trackpad). UI stays clickable
// because we only look on drags that start over the canvas (not the gizmo).
let looking = false;
const canvas = renderer.domElement;
canvas.addEventListener("pointerdown", (e) => {
  if (e.button !== 0 || gizmoDragging) return;
  looking = true;
});
window.addEventListener("pointerup", () => {
  looking = false;
});
window.addEventListener("pointermove", (e) => {
  if (!looking || gizmoDragging) return;
  yaw -= e.movementX * LOOK_SENS;
  pitch -= e.movementY * LOOK_SENS;
  applyLook();
});

const KEYMAP = {
  KeyW: "f", ArrowUp: "f",
  KeyS: "b", ArrowDown: "b",
  KeyA: "l", ArrowLeft: "l",
  KeyD: "r", ArrowRight: "r",
  KeyE: "u", // up
  KeyQ: "d", // down
};
function clearMove() {
  for (const k of Object.keys(move)) move[k] = false;
}
window.addEventListener("keydown", (e) => {
  if (fieldFocused) return;
  if (e.code === "ShiftLeft" || e.code === "ShiftRight") move.fast = true;
  const m = KEYMAP[e.code];
  if (m) {
    move[m] = true;
    e.preventDefault();
  }
});
window.addEventListener("keyup", (e) => {
  if (e.code === "ShiftLeft" || e.code === "ShiftRight") move.fast = false;
  const m = KEYMAP[e.code];
  if (m) move[m] = false;
});

const WORLD_UP = new THREE.Vector3(0, 1, 0);
const _fwd = new THREE.Vector3();
const _right = new THREE.Vector3();
const _dir = new THREE.Vector3();
function updateMovement(delta) {
  if (fieldFocused) return;
  // WASD move on the horizontal plane (constant height); Q/E handle up/down.
  camera.getWorldDirection(_fwd);
  _fwd.y = 0;
  _fwd.normalize();
  _right.crossVectors(_fwd, WORLD_UP).normalize();
  _dir.set(0, 0, 0);
  if (move.f) _dir.add(_fwd);
  if (move.b) _dir.sub(_fwd);
  if (move.r) _dir.add(_right);
  if (move.l) _dir.sub(_right);
  if (move.u) _dir.y += 1;
  if (move.d) _dir.y -= 1;
  if (_dir.lengthSq() === 0) return;
  _dir.normalize();
  camera.position.addScaledVector(_dir, moveSpeed * (move.fast ? 3.5 : 1) * delta);
}

// Pause movement while typing in a field; clear held keys so none get stuck.
document.addEventListener("focusin", (e) => {
  if (["INPUT", "SELECT", "TEXTAREA"].includes(e.target.tagName)) {
    fieldFocused = true;
    clearMove();
  }
});
document.addEventListener("focusout", () => {
  fieldFocused = false;
});

const gizmo = new TransformControls(camera, renderer.domElement);
gizmo.setMode("translate");
gizmo.setSpace("world");
gizmo.size = 0.3; // compact, fixed on-screen size (SuperSplat-style); adjustable
const gizmoHelper = gizmo.getHelper ? gizmo.getHelper() : gizmo;
scene.add(gizmoHelper);
gizmo.addEventListener("dragging-changed", (e) => {
  gizmoDragging = e.value;
  if (e.value) looking = false;
});
gizmo.addEventListener("objectChange", () => {
  if (gizmo.mode === "scale" && gizmo.object) {
    // Spark splats only support uniform scale.
    const s = (gizmo.object.scale.x + gizmo.object.scale.y + gizmo.object.scale.z) / 3;
    gizmo.object.scale.setScalar(s);
  }
  syncFieldsFromObject();
});

function resize() {
  const w = viewport.clientWidth;
  const h = viewport.clientHeight;
  // updateStyle=true so the canvas CSS size matches the viewport (the buffer
  // stays w*dpr for crispness). Without this, on HiDPI the canvas displays at
  // 2x, overflows the grid cell, and the centered overlay lands bottom-right.
  renderer.setSize(w, h, true);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
window.addEventListener("resize", resize);
resize();

renderer.setAnimationLoop(() => {
  updateMovement(clock.getDelta());
  // Enforce a level horizon every frame: orientation is derived solely from
  // yaw/pitch (roll fixed at 0), so nothing can introduce camera roll.
  camera.up.set(0, 1, 0);
  applyLook();
  renderer.render(scene, camera);
});

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
const objects = []; // { id, name, mesh, swatch }
let selected = null;
let nextId = 1;
const SWATCHES = ["#5b8cff", "#43c97f", "#ffb454", "#ff6b6b", "#c77dff", "#4dd0e1", "#f78fb3", "#9ccc65"];

const SPLAT_EXT = new Set([".spz", ".ply", ".splat", ".ksplat"]);
const extOf = (name) => {
  const i = name.lastIndexOf(".");
  return i < 0 ? "" : name.slice(i).toLowerCase();
};

const el = (id) => document.getElementById(id);
const fmtBytes = (n) => {
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1073741824) return `${(n / 1048576).toFixed(1)} MB`;
  return `${(n / 1073741824).toFixed(2)} GB`;
};

// ---------------------------------------------------------------------------
// Folder + file list
// ---------------------------------------------------------------------------
let appConfig = { buildLod: false };
async function loadConfig() {
  appConfig = await fetch("/api/config").then((r) => r.json());
  el("dirInput").value = appConfig.dir;
  await refreshFiles();
}

// Pre-build a streamable LoD .rad on the server (needed for >~30M-splat files,
// where in-browser LoD building crashes). Resolves with the .rad filename.
function buildLod(fileName) {
  return new Promise(async (resolve, reject) => {
    try {
      const resp = await fetch("/api/buildlod", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ file: fileName }),
      });
      const r = resp.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      let rad = null;
      while (true) {
        const { value, done } = await r.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          const ev = JSON.parse(line);
          if (ev.stage === "start") setHud(`Building LoD for ${fileName} — one-time, ~1–2 min for big files (cached after)…`);
          else if (ev.stage === "cached") setHud(`Using cached LoD for ${fileName}`);
          else if (ev.stage === "progress") setHud(`Building LoD: ${ev.line}`);
          else if (ev.stage === "done") rad = ev.rad;
          else if (ev.stage === "error") return reject(new Error(ev.error));
        }
      }
      if (rad) resolve(rad);
      else reject(new Error("LoD build produced no file"));
    } catch (e) {
      reject(e);
    }
  });
}

async function setDir() {
  const dir = el("dirInput").value.trim();
  const status = el("dirStatus");
  status.textContent = "Opening...";
  try {
    const r = await fetch("/api/dir", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dir }),
    }).then((res) => res.json());
    if (!r.ok) throw new Error(r.error);
    el("dirInput").value = r.dir;
    status.textContent = `${r.files.length} splat file(s)`;
    renderFileList(r.files);
  } catch (e) {
    status.textContent = `Error: ${e.message}`;
  }
}

async function refreshFiles() {
  const r = await fetch("/api/files").then((res) => res.json());
  el("dirStatus").textContent = `${r.files.length} splat file(s)`;
  renderFileList(r.files);
}

function renderFileList(files) {
  const ul = el("fileList");
  ul.innerHTML = "";
  if (!files.length) {
    ul.innerHTML = `<li class="hint" style="border:none;background:none;">No .spz / .ply files here yet.</li>`;
    return;
  }
  for (const f of files) {
    const li = document.createElement("li");
    li.innerHTML = `
      <span class="name" title="${f.name}">${f.name}</span>
      <span class="meta">${fmtBytes(f.size)}</span>
      <button class="btn tiny add">Add</button>`;
    li.querySelector(".add").addEventListener("click", () => addObject(f.name));
    ul.appendChild(li);
  }
}

// ---------------------------------------------------------------------------
// Objects (loaded splats)
// ---------------------------------------------------------------------------
async function addObject(fileName) {
  const swatch = SWATCHES[objects.length % SWATCHES.length];
  const id = nextId++;
  const entry = { id, name: fileName, mesh: null, swatch, loading: true, visible: true };
  objects.push(entry);
  renderObjectList();
  setHud(`Loading ${fileName}...`);

  try {
    let meshOpts;
    if (appConfig.buildLod) {
      // Offline LoD build (handles 30M+); load the streamable .rad.
      try {
        const rad = await buildLod(fileName);
        meshOpts = { url: `/files/${encodeURIComponent(rad)}`, paged: true };
      } catch (err) {
        setHud(`LoD build failed (${err.message}); loading directly…`);
        meshOpts = { url: `/files/${encodeURIComponent(fileName)}`, lod: true };
      }
    } else {
      meshOpts = { url: `/files/${encodeURIComponent(fileName)}`, lod: true };
    }
    const mesh = new SplatMesh(meshOpts);
    await mesh.initialized;
    entry.mesh = mesh;
    entry.loading = false;
    world.add(mesh);
    el("overlay").style.display = "none";
    renderObjectList();
    select(entry);
    // Fetch true bounds so framing is correct; paged meshes have no usable
    // geometry box right after load (splats stream in lazily) which otherwise
    // parks the camera inside the world.
    setHud(`Measuring ${fileName}…`);
    entry.localBox = await fetchBounds(fileName);
    await applyAutoLevel(entry, fileName);
    frameAll();
    setHud(`Loaded ${fileName}`);
    updateExportEnabled();
  } catch (e) {
    entry.loading = false;
    entry.error = e.message;
    renderObjectList();
    setHud(`Failed to load ${fileName}: ${e.message}`);
  }
}

function toggleVisible(entry) {
  entry.visible = entry.visible === false;
  if (entry.mesh) entry.mesh.visible = entry.visible;
  // Hiding the selected object also detaches the gizmo so it isn't left floating.
  if (entry === selected && !entry.visible) select(null);
  renderObjectList();
}

function removeObject(entry) {
  const i = objects.indexOf(entry);
  if (i >= 0) objects.splice(i, 1);
  if (entry.mesh) {
    world.remove(entry.mesh);
    entry.mesh.dispose?.();
  }
  if (selected === entry) select(null);
  if (!objects.length) el("overlay").style.display = "grid";
  renderObjectList();
  updateExportEnabled();
}

function renderObjectList() {
  const ul = el("objectList");
  ul.innerHTML = "";
  el("objectEmpty").style.display = objects.length >= 2 ? "none" : "block";
  for (const o of objects) {
    const li = document.createElement("li");
    if (o === selected) li.classList.add("sel");
    const status = o.loading ? " (loading…)" : o.error ? " (error)" : "";
    const hidden = o.visible === false;
    const canLevel = o.levelEuler && (o.levelTilt || 0) >= 0.4;
    const lvlBtn = canLevel
      ? `<button class="btn tiny lvl" title="Auto-level (${o.levelTilt.toFixed(1)}° tilt) — toggle">${o.leveled ? "⊿" : "△"}</button>`
      : "";
    li.innerHTML = `
      <span class="swatch" style="background:${o.swatch}"></span>
      <span class="name" title="${o.name}">${o.name}${status}</span>
      ${lvlBtn}
      <button class="btn tiny eye" title="Show / hide">${hidden ? "🚫" : "👁"}</button>
      <button class="btn tiny rm" title="Remove">&times;</button>`;
    li.addEventListener("click", (ev) => {
      if (ev.target.closest(".rm") || ev.target.closest(".eye") || ev.target.closest(".lvl")) return;
      if (o.mesh) select(o);
    });
    const lvlEl = li.querySelector(".lvl");
    if (lvlEl) lvlEl.addEventListener("click", () => setLevel(o, !o.leveled));
    li.querySelector(".eye").addEventListener("click", () => toggleVisible(o));
    li.querySelector(".rm").addEventListener("click", () => removeObject(o));
    if (hidden) li.style.opacity = "0.5";
    ul.appendChild(li);
  }
}

function select(entry) {
  selected = entry;
  if (entry && entry.mesh) {
    gizmo.attach(entry.mesh);
    el("transformPanel").hidden = false;
    el("selName").textContent = entry.name;
    syncFieldsFromObject();
  } else {
    gizmo.detach();
    el("transformPanel").hidden = true;
  }
  renderObjectList();
}

// ---------------------------------------------------------------------------
// Transform fields (numeric <-> object)
// ---------------------------------------------------------------------------
const _euler = new THREE.Euler();
const RAD2DEG = 180 / Math.PI;
const DEG2RAD = Math.PI / 180;

function syncFieldsFromObject() {
  if (!selected?.mesh) return;
  const m = selected.mesh;
  const f = (k) => document.querySelector(`[data-t="${k}"]`);
  f("px").value = m.position.x.toFixed(3);
  f("py").value = m.position.y.toFixed(3);
  f("pz").value = m.position.z.toFixed(3);
  _euler.setFromQuaternion(m.quaternion, "XYZ");
  f("rx").value = (_euler.x * RAD2DEG).toFixed(1);
  f("ry").value = (_euler.y * RAD2DEG).toFixed(1);
  f("rz").value = (_euler.z * RAD2DEG).toFixed(1);
  f("s").value = m.scale.x.toFixed(4);
}

function applyFieldsToObject() {
  if (!selected?.mesh) return;
  const m = selected.mesh;
  const v = (k) => parseFloat(document.querySelector(`[data-t="${k}"]`).value) || 0;
  m.position.set(v("px"), v("py"), v("pz"));
  _euler.set(v("rx") * DEG2RAD, v("ry") * DEG2RAD, v("rz") * DEG2RAD, "XYZ");
  m.quaternion.setFromEuler(_euler);
  const s = parseFloat(document.querySelector('[data-t="s"]').value);
  m.scale.setScalar(s > 0 ? s : 0.0001);
}

document.querySelectorAll(".num").forEach((inp) => {
  inp.addEventListener("change", applyFieldsToObject);
});

// ---------------------------------------------------------------------------
// Gizmo modes + view controls
// ---------------------------------------------------------------------------
function setMode(mode) {
  gizmo.setMode(mode);
  document.querySelectorAll(".btn.tool").forEach((b) => {
    b.classList.toggle("active", b.dataset.mode === mode);
  });
}
document.querySelectorAll(".btn.tool").forEach((b) => {
  b.addEventListener("click", () => setMode(b.dataset.mode));
});
setMode("translate");

window.addEventListener("keydown", (e) => {
  if (["INPUT", "SELECT", "TEXTAREA"].includes(document.activeElement?.tagName)) return;
  // 1/2/3 pick gizmo mode (W/E/R/A/S/D/Q/F now fly the camera).
  if (e.key === "1") setMode("translate");
  else if (e.key === "2") setMode("rotate");
  else if (e.key === "3") setMode("scale");
  else if (e.key === "Escape") select(null);
});

el("orientSelect").addEventListener("change", (e) => {
  orient.preset = e.target.value;
  applyWorldOrientation();
  frameAll();
});

function readTilt() {
  orient.tx = parseFloat(el("tiltX").value) || 0;
  orient.ty = parseFloat(el("tiltY").value) || 0;
  orient.tz = parseFloat(el("tiltZ").value) || 0;
  applyWorldOrientation();
}
for (const id of ["tiltX", "tiltY", "tiltZ"]) {
  el(id).addEventListener("input", readTilt);
}
el("levelResetBtn").addEventListener("click", () => {
  for (const id of ["tiltX", "tiltY", "tiltZ"]) el(id).value = "0";
  readTilt();
});

el("lodSlider").addEventListener("input", (e) => {
  const v = parseFloat(e.target.value);
  spark.lodSplatScale = v;
  el("lodVal").textContent = `${v.toFixed(2)}×`;
});

// Movement speed (units/sec). frameAll() rescales the slider's range to the
// scene so the default feels right whatever the world size.
let speedUserSet = false;
el("speedSlider").addEventListener("input", (e) => {
  speedUserSet = true;
  moveSpeed = parseFloat(e.target.value);
  el("speedVal").textContent = moveSpeed.toFixed(1);
});
function setSpeedFromScene(size) {
  if (speedUserSet) return; // respect a manual choice
  const base = Math.max(0.5, size * 0.12);
  const slider = el("speedSlider");
  slider.min = (base * 0.1).toFixed(2);
  slider.max = (base * 6).toFixed(2);
  slider.step = (base / 100).toFixed(3);
  slider.value = base.toFixed(2);
  moveSpeed = base;
  el("speedVal").textContent = base.toFixed(1);
}

el("gizmoSlider").addEventListener("input", (e) => {
  const v = parseFloat(e.target.value);
  gizmo.size = v;
  el("gizmoVal").textContent = `${v.toFixed(2)}×`;
});

// Field of view. Wide FOV exaggerates perspective and makes a scene look
// "warped" near the edges; ~45-50° looks natural.
el("fovSlider").addEventListener("input", (e) => {
  const v = parseFloat(e.target.value);
  camera.fov = v;
  camera.updateProjectionMatrix();
  el("fovVal").textContent = `${v.toFixed(0)}°`;
});

el("gridToggle").addEventListener("change", (e) => {
  gridVisible = e.target.checked;
  if (gridHelper) gridHelper.visible = gridVisible;
});

el("frameBtn").addEventListener("click", frameAll);
el("resetTformBtn").addEventListener("click", () => {
  if (!selected?.mesh) return;
  selected.mesh.position.set(0, 0, 0);
  selected.mesh.quaternion.identity();
  selected.mesh.scale.setScalar(1);
  selected.leveled = false;
  syncFieldsFromObject();
  renderObjectList();
});

// Auto-level a tilted capture: the server measures its "up" axis and returns
// the rotation (Euler XYZ deg) that makes it upright. Applied to the mesh so it
// bakes into the export. Stored as `levelEuler` so it can be reapplied/removed.
async function applyAutoLevel(entry, fileName) {
  try {
    const r = await fetch(`/api/level/${encodeURIComponent(fileName)}`);
    if (!r.ok) return;
    const j = await r.json();
    if (!j.available || !Array.isArray(j.euler)) return;
    entry.levelEuler = j.euler;
    entry.levelTilt = j.tiltDeg || 0;
    if (entry.levelTilt < 0.4) return; // already upright
    setLevel(entry, true);
  } catch {
    // leveling is best-effort
  }
}

function setLevel(entry, on) {
  if (!entry.mesh || !entry.levelEuler) return;
  entry.leveled = on;
  if (on) {
    const [ex, ey, ez] = entry.levelEuler;
    _euler.set(ex * DEG2RAD, ey * DEG2RAD, ez * DEG2RAD, "XYZ");
    entry.mesh.quaternion.setFromEuler(_euler);
  } else {
    entry.mesh.quaternion.identity();
  }
  if (selected === entry) syncFieldsFromObject();
  renderObjectList();
}

async function fetchBounds(fileName) {
  try {
    const r = await fetch(`/api/bounds/${encodeURIComponent(fileName)}`);
    if (!r.ok) return null;
    const j = await r.json();
    if (!j.available || !j.min || !j.max) return null;
    return new THREE.Box3(
      new THREE.Vector3().fromArray(j.min),
      new THREE.Vector3().fromArray(j.max),
    );
  } catch {
    return null;
  }
}

function worldBoxFor(o) {
  o.mesh.updateMatrixWorld(true);
  // Prefer the true (server-measured) local AABB transformed into world space;
  // fall back to the mesh's own box (works for non-paged / non-.spz meshes).
  if (o.localBox) return o.localBox.clone().applyMatrix4(o.mesh.matrixWorld);
  const b = new THREE.Box3().setFromObject(o.mesh);
  return b;
}

function frameAll() {
  const vis = objects.filter((o) => o.mesh && o.visible !== false);
  const list = vis.length ? vis : objects.filter((o) => o.mesh);
  if (!list.length) return;
  const box = new THREE.Box3();
  let any = false;
  for (const o of list) {
    const tmp = worldBoxFor(o);
    if (!tmp.isEmpty() && isFinite(tmp.min.x) && isFinite(tmp.max.x)) {
      box.union(tmp);
      any = true;
    }
  }
  if (!any) return;
  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3()).length() || 1;
  camera.position.copy(center).add(new THREE.Vector3(0, 0, size * 0.9));
  lookAtTarget(center);
  camera.near = Math.max(size / 5000, 0.001);
  camera.far = size * 50;
  camera.updateProjectionMatrix();
  // Scale movement speed to the scene so navigation feels right at any size.
  setSpeedFromScene(size);
  updateGrid(box);
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();

function updateExportEnabled() {
  const ready = objects.filter((o) => o.mesh).length >= 1;
  el("exportBtn").disabled = !ready;
}

el("exportBtn").addEventListener("click", exportMerged);

let lastExportName = null;

// Build a streaming LoD .rad from the just-exported file and offer it for
// download. Best for three.js + Spark at high splat counts (avoids the GPU
// "texture too large" limit that plain .spz hits in non-paged viewers).
el("buildRadBtn").addEventListener("click", async () => {
  if (!lastExportName) return;
  const btn = el("buildRadBtn");
  const status = el("exportStatus");
  btn.disabled = true;
  try {
    const rad = await buildLod(lastExportName);
    const dlRad = el("dlRad");
    dlRad.href = `/files/${encodeURIComponent(rad)}`;
    dlRad.setAttribute("download", rad);
    dlRad.hidden = false;
    status.className = "status good";
    status.textContent = `Streaming LoD ready: ${rad}`;
  } catch (e) {
    status.className = "status bad";
    status.textContent = `LoD build failed: ${e.message}`;
  } finally {
    btn.disabled = false;
  }
});

async function exportMerged() {
  const ready = objects.filter((o) => o.mesh);
  if (!ready.length) return;
  const status = el("exportStatus");
  status.className = "status";
  el("exportBtn").disabled = true;
  el("exportDownloads").hidden = true;
  el("dlRad").hidden = true;

  const inputs = ready.map((o) => {
    o.mesh.updateMatrixWorld(true);
    o.mesh.matrixWorld.decompose(_p, _q, _s);
    const scale = (_s.x + _s.y + _s.z) / 3;
    return {
      file: o.name,
      transform: {
        translate: [_p.x, _p.y, _p.z],
        quaternion: [_q.x, _q.y, _q.z, _q.w],
        scale,
      },
    };
  });

  const body = {
    output: el("outName").value.trim() || "merged",
    maxSh: parseInt(el("maxSh").value, 10),
    fractionalBits: parseInt(el("fracBits").value, 10),
    inputs,
  };

  try {
    const resp = await fetch("/api/export", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    let done = null;
    while (true) {
      const { value, done: streamDone } = await reader.read();
      if (streamDone) break;
      buf += decoder.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        const ev = JSON.parse(line);
        if (ev.stage === "read") status.textContent = `Reading ${ev.file}…`;
        else if (ev.stage === "encode") status.textContent = `Merging ${(ev.total || 0).toLocaleString()} splats from ${ev.count} file(s)…`;
        else if (ev.stage === "merge") status.textContent = `Merging ${ev.file} (${ev.index}/${ev.of})…`;
        else if (ev.stage === "write") status.textContent = `Encoding & writing ${ev.path}…`;
        else if (ev.stage === "done") done = ev;
        else if (ev.stage === "error") throw new Error(ev.error);
      }
    }
    if (done) {
      status.className = "status good";
      const splats = done.numSplats != null ? done.numSplats.toLocaleString() : "?";
      status.textContent = `Saved ${done.name}\n${splats} splats · ${fmtBytes(done.bytes)}` +
        (done.clipped ? `\n${done.clipped} splats clipped (lower precision to fix)` : "");
      const dlSpz = el("dlSpz");
      dlSpz.href = `/files/${encodeURIComponent(done.name)}`;
      dlSpz.setAttribute("download", done.name);
      lastExportName = done.name;
      el("buildRadBtn").style.display = appConfig.buildLod ? "" : "none";
      el("exportDownloads").hidden = false;
      await refreshFiles();
    } else {
      throw new Error("Export finished without a result");
    }
  } catch (e) {
    status.className = "status bad";
    status.textContent = `Export failed: ${e.message}`;
  } finally {
    updateExportEnabled();
  }
}

function setHud(text) {
  el("hud").textContent = text;
}

// ---------------------------------------------------------------------------
// Wire up + boot
// ---------------------------------------------------------------------------
setHud("WASD move · Q/E down·up · Shift faster · drag to look · gizmo modes 1/2/3");

// --- Drag and drop: upload dropped splat files into the working folder ------
function uploadFile(file) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `/api/upload?name=${encodeURIComponent(file.name)}`);
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) {
        const pct = Math.floor((e.loaded / e.total) * 100);
        setHud(`Copying ${file.name} … ${pct}% (${fmtBytes(e.loaded)} / ${fmtBytes(e.total)})`);
      }
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve(JSON.parse(xhr.responseText));
      else {
        let msg = `${xhr.status}`;
        try { msg = JSON.parse(xhr.responseText).error || msg; } catch {}
        reject(new Error(msg));
      }
    };
    xhr.onerror = () => reject(new Error("network error"));
    xhr.send(file);
  });
}

const dropZone = document.getElementById("viewport");
function showDrag(on) {
  dropZone.classList.toggle("dragging", on);
}
["dragenter", "dragover"].forEach((ev) =>
  window.addEventListener(ev, (e) => {
    if (e.dataTransfer?.types?.includes("Files")) {
      e.preventDefault();
      showDrag(true);
    }
  }),
);
["dragleave", "dragend"].forEach((ev) =>
  window.addEventListener(ev, (e) => {
    if (e.target === document || e.relatedTarget === null) showDrag(false);
  }),
);
window.addEventListener("drop", async (e) => {
  e.preventDefault();
  showDrag(false);
  const files = [...(e.dataTransfer?.files || [])];
  const splats = files.filter((f) => SPLAT_EXT.has(extOf(f.name)));
  const skipped = files.length - splats.length;
  if (!splats.length) {
    setHud(
      files.length
        ? `Unsupported file type. Use .spz / .ply / .splat / .ksplat`
        : "",
    );
    return;
  }
  for (const f of splats) {
    try {
      setHud(`Copying ${f.name} …`);
      await uploadFile(f);
      await refreshFiles();
      await addObject(f.name);
    } catch (err) {
      setHud(`Couldn't add ${f.name}: ${err.message}`);
    }
  }
  if (skipped) setHud((el("hud").textContent || "") + ` · skipped ${skipped} unsupported file(s)`);
});

el("dirBtn").addEventListener("click", setDir);
el("dirInput").addEventListener("keydown", (e) => {
  if (e.key === "Enter") setDir();
});
el("refreshBtn").addEventListener("click", refreshFiles);

loadConfig();
