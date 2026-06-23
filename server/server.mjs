import express from "express";
import ViteExpress from "vite-express";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..");
const WORKER = path.join(__dirname, "lib", "export-worker.mjs");

// Heap budget (MB) for the export child process. Big merges need lots of RAM.
const EXPORT_HEAP_MB = Number(process.env.EXPORT_HEAP_MB || 24576);
const PORT = Number(process.env.PORT || 5179);

const SPLAT_EXT = new Set([".spz", ".ply", ".splat", ".ksplat"]);

// build-lod (from the Spark repo) pre-builds a streamable .rad LoD tree offline.
// In-browser `lod: true` only handles ~30M splats; bigger files need this.
const SPARK_REPO = process.env.SPARK_REPO
  ? path.resolve(process.env.SPARK_REPO)
  : path.join(os.homedir(), "spark");
const BUILD_LOD =
  process.env.BUILD_LOD || path.join(SPARK_REPO, "rust", "target", "release", "build-lod");
const HAS_BUILD_LOD = fs.existsSync(BUILD_LOD);

const radNameFor = (name) => `${name.replace(/\.[^.]+$/, "")}-lod.rad`;

// The folder the tool reads splat files from and writes exports to.
let workingDir = process.env.SPLAT_DIR
  ? path.resolve(process.env.SPLAT_DIR)
  : path.join(PROJECT_ROOT, "splats");
fs.mkdirSync(workingDir, { recursive: true });

const app = express();
app.use(express.json({ limit: "5mb" }));

async function listFiles() {
  const entries = await fsp.readdir(workingDir, { withFileTypes: true });
  const out = [];
  for (const e of entries) {
    if (!e.isFile()) continue;
    const ext = path.extname(e.name).toLowerCase();
    if (!SPLAT_EXT.has(ext)) continue;
    const st = await fsp.stat(path.join(workingDir, e.name));
    out.push({ name: e.name, size: st.size, ext });
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

app.get("/api/config", (req, res) => {
  res.json({
    dir: workingDir,
    home: os.homedir(),
    heapMb: EXPORT_HEAP_MB,
    buildLod: HAS_BUILD_LOD,
  });
});

// Pre-build a streamable .rad LoD tree for a file (cached). Streams ndjson progress.
app.post("/api/buildlod", async (req, res) => {
  const file = path.basename(String(req.body?.file || ""));
  // Default to the higher-quality bhatt-lod method; `quick` opts into tiny-lod.
  const quick = !!req.body?.quick;
  res.setHeader("Content-Type", "application/x-ndjson");
  const send = (o) => res.write(JSON.stringify(o) + "\n");

  if (!file || !SPLAT_EXT.has(path.extname(file).toLowerCase())) {
    send({ stage: "error", ok: false, error: "Unsupported file" });
    return res.end();
  }
  if (!HAS_BUILD_LOD) {
    send({ stage: "error", ok: false, error: "build-lod not found", missing: true });
    return res.end();
  }

  const src = path.join(workingDir, file);
  const radName = radNameFor(file);
  const radPath = path.join(workingDir, radName);

  // Cache: reuse the .rad if it exists and is newer than the source.
  try {
    const [s, r] = await Promise.all([fsp.stat(src), fsp.stat(radPath)]);
    if (r.mtimeMs >= s.mtimeMs) {
      send({ stage: "cached", rad: radName });
      send({ stage: "done", ok: true, rad: radName });
      return res.end();
    }
  } catch {
    // no cache; build below
  }

  send({ stage: "start", file });
  const args = [file, quick ? "--quick" : "--quality"];
  const child = spawn(BUILD_LOD, args, { cwd: workingDir });

  const onLine = (d) => {
    const text = d.toString();
    const last = text.trim().split("\n").pop();
    if (last) send({ stage: "progress", line: last.slice(0, 200) });
  };
  child.stdout.on("data", onLine);
  child.stderr.on("data", onLine);

  let finished = false;
  child.on("close", async (code) => {
    finished = true;
    if (code === 0 && fs.existsSync(radPath)) {
      send({ stage: "done", ok: true, rad: radName });
    } else if (!res.writableEnded) {
      send({ stage: "error", ok: false, error: `build-lod exited with code ${code}` });
    }
    if (!res.writableEnded) res.end();
  });
  child.on("error", (e) => {
    if (!res.writableEnded) {
      send({ stage: "error", ok: false, error: e.message });
      res.end();
    }
  });
  res.on("close", () => {
    if (!finished && !child.killed) child.kill();
  });
});

const BOUNDS_WORKER = path.join(__dirname, "lib", "bounds-worker.mjs");
const LEVEL_WORKER = path.join(__dirname, "lib", "level-worker.mjs");

function runWorkerJson(workerPath, src, res, cachePath) {
  const child = spawn(process.execPath, ["--max-old-space-size=12288", workerPath, src]);
  let out = "", err = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (err += d));
  child.on("error", (e) => {
    if (!res.headersSent) res.status(500).json({ error: e.message });
  });
  child.on("close", async (code) => {
    if (code !== 0) {
      if (!res.headersSent) res.status(500).json({ error: err.trim() || `exit ${code}` });
      return;
    }
    try {
      const data = JSON.parse(out);
      if (cachePath) await fsp.writeFile(cachePath, JSON.stringify(data));
      res.json({ available: true, ...data });
    } catch (e) {
      if (!res.headersSent) res.status(500).json({ error: e.message });
    }
  });
}

// Estimated level correction (Euler XYZ degrees) to make a tilted .spz upright.
app.get("/api/level/:name", async (req, res) => {
  const name = path.basename(req.params.name);
  const src = path.join(workingDir, name);
  if (name.includes("..") || !fs.existsSync(src)) {
    return res.status(404).json({ error: "Not found" });
  }
  if (path.extname(name).toLowerCase() !== ".spz") return res.json({ available: false });
  const cachePath = path.join(workingDir, `${name}.level.json`);
  try {
    const [s, c] = await Promise.all([fsp.stat(src), fsp.stat(cachePath)]);
    if (c.mtimeMs >= s.mtimeMs) {
      return res.json({ available: true, ...JSON.parse(await fsp.readFile(cachePath, "utf8")) });
    }
  } catch {
    // compute below
  }
  runWorkerJson(LEVEL_WORKER, src, res, cachePath);
});

// Return the true AABB (of splat centers) for a .spz, cached to <name>.bounds.json.
// Used so the viewer can frame the camera correctly: paged/LoD meshes don't have
// usable geometry bounds right after load (splats stream in lazily).
app.get("/api/bounds/:name", async (req, res) => {
  const name = path.basename(req.params.name);
  const ext = path.extname(name).toLowerCase();
  const src = path.join(workingDir, name);
  if (name.includes("..") || !fs.existsSync(src)) {
    return res.status(404).json({ error: "Not found" });
  }
  if (ext !== ".spz") {
    // Only .spz is parseable here; the client falls back to mesh bounds.
    return res.json({ available: false });
  }
  const cachePath = path.join(workingDir, `${name}.bounds.json`);
  try {
    const [s, c] = await Promise.all([fsp.stat(src), fsp.stat(cachePath)]);
    if (c.mtimeMs >= s.mtimeMs) {
      return res.json({ available: true, ...JSON.parse(await fsp.readFile(cachePath, "utf8")) });
    }
  } catch {
    // no cache; compute below
  }

  const child = spawn(process.execPath, ["--max-old-space-size=8192", BOUNDS_WORKER, src]);
  let out = "";
  let err = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (err += d));
  child.on("error", (e) => {
    if (!res.headersSent) res.status(500).json({ error: e.message });
  });
  child.on("close", async (code) => {
    if (code !== 0) {
      if (!res.headersSent) res.status(500).json({ error: err.trim() || `exit ${code}` });
      return;
    }
    try {
      const data = JSON.parse(out);
      await fsp.writeFile(cachePath, JSON.stringify(data));
      res.json({ available: true, ...data });
    } catch (e) {
      if (!res.headersSent) res.status(500).json({ error: e.message });
    }
  });
});

app.get("/api/files", async (req, res) => {
  try {
    res.json({ dir: workingDir, files: await listFiles() });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post("/api/dir", async (req, res) => {
  let dir = String(req.body?.dir || "").trim();
  if (dir.startsWith("~")) dir = path.join(os.homedir(), dir.slice(1));
  dir = path.resolve(dir);
  try {
    const st = await fsp.stat(dir);
    if (!st.isDirectory()) throw new Error("Path is not a directory");
    workingDir = dir;
    res.json({ ok: true, dir: workingDir, files: await listFiles() });
  } catch (e) {
    res.status(400).json({ ok: false, error: e.message });
  }
});

// Stream-upload a file into the working dir (used by drag-and-drop). The body
// is the raw file bytes; ?name=<filename>. Streamed to disk, so large files
// (hundreds of MB+) don't buffer in memory.
app.post("/api/upload", (req, res) => {
  const name = path.basename(String(req.query.name || ""));
  const ext = path.extname(name).toLowerCase();
  if (!name || name.includes("..")) {
    return res.status(400).json({ error: "Invalid file name" });
  }
  if (!SPLAT_EXT.has(ext)) {
    return res.status(400).json({ error: `Unsupported type: ${ext || "(none)"}` });
  }
  const dest = path.join(workingDir, name);
  const tmp = `${dest}.part`;
  const ws = fs.createWriteStream(tmp);
  req.pipe(ws);
  ws.on("error", (e) => {
    if (!res.headersSent) res.status(500).json({ error: e.message });
  });
  ws.on("finish", async () => {
    try {
      await fsp.rename(tmp, dest);
      const st = await fsp.stat(dest);
      res.json({ ok: true, name, size: st.size });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });
  req.on("aborted", () => {
    ws.destroy();
    fs.unlink(tmp, () => {});
  });
});

// Serve a splat file from the working dir (used by the Spark preview loader).
app.get("/files/:name", (req, res) => {
  const name = req.params.name;
  if (name.includes("/") || name.includes("\\") || name.includes("..")) {
    return res.status(400).end();
  }
  const fp = path.join(workingDir, name);
  if (!fs.existsSync(fp)) return res.status(404).end();
  res.sendFile(fp);
});

// Streaming export. Body: { output, maxSh, fractionalBits, inputs:[{file, transform}] }
// Responds with newline-delimited JSON progress events.
app.post("/api/export", (req, res) => {
  const body = req.body || {};
  if (!Array.isArray(body.inputs) || body.inputs.length < 1) {
    return res.status(400).json({ error: "Need at least one input" });
  }
  res.setHeader("Content-Type", "application/x-ndjson");
  res.setHeader("Cache-Control", "no-cache");

  const child = spawn(
    process.execPath,
    [`--max-old-space-size=${EXPORT_HEAP_MB}`, WORKER],
    { cwd: PROJECT_ROOT },
  );

  child.stdin.end(JSON.stringify({ ...body, workingDir }));
  // Forward only valid JSON lines; drop any stray non-JSON stdout so it can
  // never corrupt the ndjson stream the browser parses.
  let stdoutBuf = "";
  child.stdout.on("data", (d) => {
    stdoutBuf += d.toString();
    let nl;
    while ((nl = stdoutBuf.indexOf("\n")) >= 0) {
      const line = stdoutBuf.slice(0, nl);
      stdoutBuf = stdoutBuf.slice(nl + 1);
      const t = line.trim();
      if (!t) continue;
      try {
        JSON.parse(t);
        res.write(t + "\n");
      } catch {
        console.error("[export] non-json:", t.slice(0, 200));
      }
    }
  });
  child.stderr.on("data", (d) => console.error("[export]", d.toString().trimEnd()));
  child.on("error", (e) => {
    if (!res.writableEnded) {
      res.write(JSON.stringify({ stage: "error", ok: false, error: e.message }) + "\n");
      res.end();
    }
  });
  let finished = false;
  child.on("close", (code, signal) => {
    finished = true;
    if (code !== 0 && !res.writableEnded) {
      const why = signal ? `killed by ${signal}` : `exited with code ${code}`;
      res.write(JSON.stringify({ stage: "error", ok: false, error: `export ${why}` }) + "\n");
    }
    if (!res.writableEnded) res.end();
  });

  // Only abort the export if the client actually disconnects mid-run.
  res.on("close", () => {
    if (!finished && !res.writableFinished && !child.killed) child.kill();
  });
});

ViteExpress.listen(app, PORT, () => {
  console.log(`\n  SPZ Merger running:  http://localhost:${PORT}`);
  console.log(`  Working folder:      ${workingDir}`);
  console.log(`  Export heap budget:  ${EXPORT_HEAP_MB} MB`);
  console.log(`  build-lod:           ${HAS_BUILD_LOD ? BUILD_LOD : "NOT FOUND (in-browser LoD, ~30M cap)"}\n`);
});
