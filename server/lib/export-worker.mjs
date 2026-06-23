// Runs as a child process with a large --max-old-space-size budget.
// Reads a job spec from stdin, merges inputs with per-object transforms,
// writes one .spz, and emits newline-delimited JSON progress to stdout.
//
// NOTE: We do NOT use Spark 2.1's transcodeSpz for SPZ inputs. That function
// calls `spz.parseSplats(...)` WITHOUT awaiting it (parseSplats is async), so
// the writer is finalized before any splats are read -> a 0-splat output file.
// We reimplement the merge here, awaiting parseSplats, and apply the exact same
// transform math (scale, then rotate, then translate) Spark uses.

import { SpzReader, SpzWriter, PlyReader, SplatFileType } from "@sparkjsdev/spark";
import fsp from "node:fs/promises";
import path from "node:path";

// stdout carries ONLY our newline-delimited JSON progress. Route any library
// logging (e.g. SpzWriter printing "Compressed ...") to stderr so it can't
// corrupt the JSON stream the browser parses.
for (const m of ["log", "info", "warn", "debug"]) {
  console[m] = (...args) => process.stderr.write(args.join(" ") + "\n");
}

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + "\n");
}

function fileTypeFor(name) {
  const key = path.extname(name).toLowerCase().slice(1).toUpperCase();
  return SplatFileType[key]; // PLY | SPZ | SPLAT | KSPLAT | undefined
}

// Rotate vector v by quaternion q = [x,y,z,w].
function rotateVec(q, vx, vy, vz) {
  const qx = q[0], qy = q[1], qz = q[2], qw = q[3];
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  return [
    vx + qw * tx + (qy * tz - qz * ty),
    vy + qw * ty + (qz * tx - qx * tz),
    vz + qw * tz + (qx * ty - qy * tx),
  ];
}

// Hamilton product a * b, each [x,y,z,w].
function mulQuat(a, b) {
  const ax = a[0], ay = a[1], az = a[2], aw = a[3];
  const bx = b[0], by = b[1], bz = b[2], bw = b[3];
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

async function openReader(file, bytes) {
  const type = fileTypeFor(file);
  if (type === SplatFileType.SPZ || (!type && file.toLowerCase().endsWith(".spz"))) {
    const r = new SpzReader({ fileBytes: bytes });
    await r.parseHeader();
    return { kind: "spz", reader: r, numSplats: r.numSplats, shDegree: r.shDegree | 0 };
  }
  if (type === SplatFileType.PLY || (!type && file.toLowerCase().endsWith(".ply"))) {
    const r = new PlyReader({ fileBytes: bytes });
    await r.parseHeader();
    return { kind: "ply", reader: r, numSplats: r.numSplats | 0, shDegree: r.shDegree | 0 };
  }
  throw new Error(`Unsupported input type for "${file}" (use .spz or .ply)`);
}

async function main() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  const job = JSON.parse(Buffer.concat(chunks).toString("utf8"));

  const {
    workingDir,
    output = "merged",
    maxSh = 3,
    fractionalBits = 12,
    inputs = [],
  } = job;

  if (!inputs.length) throw new Error("No inputs provided");

  // Pass 1: read each file once, parse headers, keep readers loaded so we don't
  // re-decompress. Tally total splats and the SH degree we can preserve.
  const loaded = [];
  let total = 0;
  let outSh = maxSh;
  for (const inp of inputs) {
    send({ stage: "read", file: inp.file });
    const buf = await fsp.readFile(path.join(workingDir, inp.file));
    const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    const rd = await openReader(inp.file, bytes);
    rd.transform = {
      t: inp.transform?.translate ?? [0, 0, 0],
      q: inp.transform?.quaternion ?? [0, 0, 0, 1],
      s: inp.transform?.scale ?? 1,
    };
    total += rd.numSplats;
    outSh = Math.min(outSh, rd.shDegree);
    loaded.push(rd);
  }

  send({ stage: "encode", count: loaded.length, total, shDegree: outSh });

  const writer = new SpzWriter({
    numSplats: total,
    shDegree: outSh,
    fractionalBits,
    flagAntiAlias: true,
  });

  // Pass 2: stream every splat through the transform into the writer.
  let base = 0;
  for (let k = 0; k < loaded.length; k++) {
    const rd = loaded[k];
    const { t, q, s } = rd.transform;
    send({ stage: "merge", index: k + 1, of: loaded.length, file: inputs[k].file });

    if (rd.kind === "spz") {
      await rd.reader.parseSplats(
        (i, x, y, z) => {
          const r = rotateVec(q, x * s, y * s, z * s);
          writer.setCenter(base + i, r[0] + t[0], r[1] + t[1], r[2] + t[2]);
        },
        (i, alpha) => writer.setAlpha(base + i, alpha),
        (i, cr, cg, cb) => writer.setRgb(base + i, cr, cg, cb),
        (i, sx, sy, sz) => writer.setScale(base + i, sx * s, sy * s, sz * s),
        (i, qx, qy, qz, qw) => {
          const m = mulQuat(q, [qx, qy, qz, qw]);
          writer.setQuat(base + i, m[0], m[1], m[2], m[3]);
        },
        (i, sh1, sh2, sh3) => {
          if (outSh >= 1 && sh1) {
            writer.setSh(
              base + i,
              sh1,
              outSh >= 2 ? sh2 : undefined,
              outSh >= 3 ? sh3 : undefined,
            );
          }
        },
      );
    } else {
      // PLY: single combined per-splat callback, then an SH callback.
      await rd.reader.parseSplats(
        (i, x, y, z, sx, sy, sz, qx, qy, qz, qw, opacity, cr, cg, cb) => {
          const r = rotateVec(q, x * s, y * s, z * s);
          writer.setCenter(base + i, r[0] + t[0], r[1] + t[1], r[2] + t[2]);
          writer.setScale(base + i, sx * s, sy * s, sz * s);
          const m = mulQuat(q, [qx, qy, qz, qw]);
          writer.setQuat(base + i, m[0], m[1], m[2], m[3]);
          writer.setAlpha(base + i, opacity);
          writer.setRgb(base + i, cr, cg, cb);
        },
        (i, sh1, sh2, sh3) => {
          if (outSh >= 1 && sh1) {
            writer.setSh(
              base + i,
              sh1,
              outSh >= 2 ? sh2 : undefined,
              outSh >= 3 ? sh3 : undefined,
            );
          }
        },
      );
    }

    base += rd.numSplats;
    // Allow the input's decoded buffers to be reclaimed before the next file.
    loaded[k] = null;
  }

  const outName = output.toLowerCase().endsWith(".spz") ? output : `${output}.spz`;
  const outPath = path.join(workingDir, outName);
  send({ stage: "write", path: outPath });
  const spzBytes = await writer.finalize();
  await fsp.writeFile(outPath, spzBytes);

  send({
    stage: "done",
    ok: true,
    path: outPath,
    name: outName,
    bytes: spzBytes.length,
    numSplats: total,
    clipped: writer.clippedCount || 0,
  });
}

main().catch((e) => {
  send({ stage: "error", ok: false, error: e?.message || String(e) });
  process.exit(1);
});
