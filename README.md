# SPZ Merger

Import two or more Gaussian splat files (`.spz` / `.ply` / `.splat` / `.ksplat`),
line them up with a transform gizmo (move / rotate / scale), and export a single
merged `.spz`.

Built for the "two game-level pieces whose doors need to line up" workflow, where
each world is tens of millions of splats and browser tools crash.

## Why it works at scale

- **Preview** uses [Spark 2.1](https://sparkjs.dev) with LoD. Files are
  pre-processed into a streamable **`.rad` LoD tree** by Spark's `build-lod`
  (run on the server), then loaded with `paged: true`. This is required above
  ~30M splats, where in-browser LoD building (`lod: true`) crashes its WASM
  worker (`RuntimeError: unreachable`). The `.rad` is **cached** next to the
  source, so the one-time build (~1–2 min for a ~500 MB / 32M-splat file) only
  happens once. If `build-lod` isn't found, the tool falls back to in-browser
  `lod: true` (fine under ~30M).
- **Export** runs in a **Node child process** (not the browser), using Spark's
  `transcodeSpz`. It reads the original files from disk, applies each object's
  world transform, and writes one `.spz`. No browser ArrayBuffer / WASM ceiling.
- The export uses the **exact same transform math** as the on-screen preview
  (quaternion-based), so **what you align is what you get**.

## Requirements

- Node.js 18+ (tested on v24)
- A modern browser (Chrome recommended)
- For >~30M-splat files: Spark's `build-lod` binary. The tool auto-detects it at
  `~/spark/rust/target/release/build-lod`. Point elsewhere with
  `SPARK_REPO=/path/to/spark` or `BUILD_LOD=/path/to/build-lod`. Build it once via
  `cd ~/spark && cargo build --release --manifest-path rust/build-lod/Cargo.toml`.
  Without it, files load with in-browser LoD (works under ~30M).

## Install & run

```bash
cd ~/Projects/spz-merger
npm install
npm start
```

Then open the printed URL (default <http://localhost:5179>).

## Usage

1. **Get your files in** — two ways:
   - **Drag & drop** `.spz` / `.ply` files onto the viewport. They're copied into
     the working folder (with a progress readout) and loaded. Best for occasional files.
   - **Working folder** — for very large files, avoid the copy: type the folder
     where they already live (e.g. `~/Desktop/levels`) and click **Open**, then
     **Add**. You can also start with `SPLAT_DIR=/path npm start`.

   Exports are written back into the working folder either way.
2. **Add** two or more files. They load with LoD and appear in the scene; the
   selected one gets a gizmo.
   - **Navigate:** `W`/`A`/`S`/`D` move on the horizontal plane, `Q`/`E` down/up,
     `Shift` to move faster, **drag to look** (yaw/pitch only — no roll).
     Use **Frame all** to re-center.
3. **Align** using the gizmo (mode keys: `1` move, `2` rotate, `3` scale) or the
   numeric fields. Scale is uniform (Gaussian splats only support uniform scale).
   - Use **View → Orientation** if a world loads upside down (OpenCV / OpenGL / Z-up).
   - **Frame all** re-centers the camera. **Detail** tunes the LoD splat budget.
4. **Export merged .spz** — set a name, choose **Max SH** (drop to 0 for the
   smallest file / base color only) and precision, then click export. Progress
   streams live; the merged file lands in your working folder.

## Try it without real data

```bash
npm run testdata   # writes testWorldA.ply + testWorldB.ply (two small cubes)
```

Then `npm start`, add both, move one aside, and export.

## Notes & limits

- `transcodeSpz` decodes all inputs into memory to re-encode. The export process
  is launched with a large heap (`--max-old-space-size`, default 24 GB). Tune with
  `EXPORT_HEAP_MB=16384 npm start` for machines with less RAM.
- Supported inputs: `.ply`, `.spz`, `.splat`, `.ksplat`. Output is always `.spz`.
- "Clipped N splats" after export means some splats fell outside the encodable
  coordinate range — lower the **Precision** (fractional bits) and re-export.
- A single huge merged `.spz` still needs `lod: true` (or a prebuilt `.rad`) to
  load on the recipient's side. For streaming delivery, run Spark's `build-lod`
  on the exported file.

## Smoke test (optional)

```bash
npm run testdata
npm start            # in one terminal
node test/smoke.mjs  # in another — drives headless Chrome, checks load + LoD
```

## Layout

```
index.html              UI markup
src/main.js             Spark preview, gizmo, export wiring
src/style.css           styles
server/server.mjs       Express + Vite middleware; file listing, serving, export stream
server/lib/export-worker.mjs   child process: transcodeSpz merge + write
server/lib/testgen.mjs         minimal 3DGS .ply generator
server/lib/make-test-splats.mjs   `npm run testdata`
test/smoke.mjs          headless-Chrome end-to-end check
```
