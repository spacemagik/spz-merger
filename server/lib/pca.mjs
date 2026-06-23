// Estimate the "up" axis of a splat cloud via PCA of its centers, and report
// how far that axis is tilted from world +Y. For mostly-flat indoor scenes the
// smallest-variance principal axis is the vertical (floor/ceiling normal).
import { SpzReader } from "@sparkjsdev/spark";
import fsp from "node:fs/promises";

function jacobiEigen(A) {
  // Symmetric 3x3 eigen-decomposition (Jacobi rotations).
  const a = A.map((r) => r.slice());
  const V = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  for (let sweep = 0; sweep < 100; sweep++) {
    let off = Math.abs(a[0][1]) + Math.abs(a[0][2]) + Math.abs(a[1][2]);
    if (off < 1e-12) break;
    for (const [p, q] of [
      [0, 1],
      [0, 2],
      [1, 2],
    ]) {
      if (Math.abs(a[p][q]) < 1e-15) continue;
      const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
      const t = Math.sign(theta) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1);
      const s = t * c;
      for (let i = 0; i < 3; i++) {
        const aip = a[i][p], aiq = a[i][q];
        a[i][p] = c * aip - s * aiq;
        a[i][q] = s * aip + c * aiq;
      }
      for (let i = 0; i < 3; i++) {
        const api = a[p][i], aqi = a[q][i];
        a[p][i] = c * api - s * aqi;
        a[q][i] = s * api + c * aqi;
      }
      for (let i = 0; i < 3; i++) {
        const vip = V[i][p], viq = V[i][q];
        V[i][p] = c * vip - s * viq;
        V[i][q] = s * vip + c * viq;
      }
    }
  }
  const vals = [a[0][0], a[1][1], a[2][2]];
  const vecs = [0, 1, 2].map((j) => [V[0][j], V[1][j], V[2][j]]);
  return { vals, vecs };
}

const file = process.argv[2];
const buf = await fsp.readFile(file);
const reader = new SpzReader({
  fileBytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
});
await reader.parseHeader();

const n = reader.numSplats;
let sx = 0, sy = 0, sz = 0;
// Two-pass would be exact; one-pass with shifted accumulation is fine here.
const cb = [];
await reader.parseSplats((i, x, y, z) => {
  sx += x; sy += y; sz += z;
  cb.push(x, y, z);
});
const mx = sx / n, my = sy / n, mz = sz / n;
let cxx = 0, cyy = 0, czz = 0, cxy = 0, cxz = 0, cyz = 0;
for (let i = 0; i < cb.length; i += 3) {
  const dx = cb[i] - mx, dy = cb[i + 1] - my, dz = cb[i + 2] - mz;
  cxx += dx * dx; cyy += dy * dy; czz += dz * dz;
  cxy += dx * dy; cxz += dx * dz; cyz += dy * dz;
}
const cov = [
  [cxx / n, cxy / n, cxz / n],
  [cxy / n, cyy / n, cyz / n],
  [cxz / n, cyz / n, czz / n],
];
const { vals, vecs } = jacobiEigen(cov);
const f = (v) => v.toFixed(4);
// The data is nominally Y-up but a few degrees off, so the true "up" is the
// principal axis whose eigenvector is closest to vertical (largest |y|).
let ui = 0;
for (let i = 1; i < 3; i++) {
  if (Math.abs(vecs[i][1]) > Math.abs(vecs[ui][1])) ui = i;
}
let up = vecs[ui].slice();
if (up[1] < 0) up = up.map((v) => -v);
const len = Math.hypot(...up);
up = up.map((v) => v / len);
const tiltDeg = (Math.acos(Math.max(-1, Math.min(1, up[1]))) * 180) / Math.PI;
// Correction = rotation that maps `up` -> +Y, expressed as Euler XYZ degrees
// (matches the viewer's Level° fields, which apply XYZ).
const axis = [up[2], 0, -up[0]]; // cross(up, +Y), normalized below
const al = Math.hypot(...axis) || 1;
const an = axis.map((v) => v / al);
const ang = (tiltDeg * Math.PI) / 180;
const s = Math.sin(ang / 2), c = Math.cos(ang / 2);
const q = [an[0] * s, an[1] * s, an[2] * s, c]; // x,y,z,w
// quaternion -> Euler XYZ
const [qx, qy, qz, qw] = q;
const ex = Math.atan2(2 * (qw * qx + qy * qz), 1 - 2 * (qx * qx + qy * qy));
const ey = Math.asin(Math.max(-1, Math.min(1, 2 * (qw * qy - qz * qx))));
const ez = Math.atan2(2 * (qw * qz + qx * qy), 1 - 2 * (qy * qy + qz * qz));
const deg = (r) => ((r * 180) / Math.PI).toFixed(2);
console.log(`${file}`);
console.log(`  eigvals: ${vals.map((v) => v.toFixed(2)).join(", ")}`);
console.log(`  eigvecs:`);
vecs.forEach((v, i) => console.log(`    [${v.map(f).join(", ")}]  (var ${vals[i].toFixed(1)})`));
console.log(`  est. up: [${up.map(f).join(", ")}]  tilt ${tiltDeg.toFixed(2)}° from +Y`);
console.log(`  Level° to apply (X,Y,Z): ${deg(ex)}, ${deg(ey)}, ${deg(ez)}`);
