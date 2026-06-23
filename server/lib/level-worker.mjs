// Estimates a splat cloud's "up" axis (PCA of centers, single streaming pass)
// and emits the rotation (Euler XYZ degrees) that levels it to world +Y.
import { SpzReader } from "@sparkjsdev/spark";
import fsp from "node:fs/promises";

function jacobiEigen(A) {
  const a = A.map((r) => r.slice());
  const V = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  for (let sweep = 0; sweep < 100; sweep++) {
    const off = Math.abs(a[0][1]) + Math.abs(a[0][2]) + Math.abs(a[1][2]);
    if (off < 1e-12) break;
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
      if (Math.abs(a[p][q]) < 1e-15) continue;
      const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
      const t = Math.sign(theta) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1);
      const s = t * c;
      for (let i = 0; i < 3; i++) {
        const aip = a[i][p], aiq = a[i][q];
        a[i][p] = c * aip - s * aiq; a[i][q] = s * aip + c * aiq;
      }
      for (let i = 0; i < 3; i++) {
        const api = a[p][i], aqi = a[q][i];
        a[p][i] = c * api - s * aqi; a[q][i] = s * api + c * aqi;
      }
      for (let i = 0; i < 3; i++) {
        const vip = V[i][p], viq = V[i][q];
        V[i][p] = c * vip - s * viq; V[i][q] = s * vip + c * viq;
      }
    }
  }
  return {
    vals: [a[0][0], a[1][1], a[2][2]],
    vecs: [0, 1, 2].map((j) => [V[0][j], V[1][j], V[2][j]]),
  };
}

const file = process.argv[2];
try {
  const buf = await fsp.readFile(file);
  const reader = new SpzReader({
    fileBytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
  });
  await reader.parseHeader();
  // Single-pass accumulation of sums and sums-of-products (no per-point storage).
  let n = 0, sx = 0, sy = 0, sz = 0, sxx = 0, syy = 0, szz = 0, sxy = 0, sxz = 0, syz = 0;
  await reader.parseSplats((i, x, y, z) => {
    n++; sx += x; sy += y; sz += z;
    sxx += x * x; syy += y * y; szz += z * z;
    sxy += x * y; sxz += x * z; syz += y * z;
  });
  const mx = sx / n, my = sy / n, mz = sz / n;
  const cov = [
    [sxx / n - mx * mx, sxy / n - mx * my, sxz / n - mx * mz],
    [sxy / n - mx * my, syy / n - my * my, syz / n - my * mz],
    [sxz / n - mx * mz, syz / n - my * mz, szz / n - mz * mz],
  ];
  const { vals, vecs } = jacobiEigen(cov);
  // Data is nominally Y-up but a few degrees off => up is the most-vertical axis.
  let ui = 0;
  for (let i = 1; i < 3; i++) if (Math.abs(vecs[i][1]) > Math.abs(vecs[ui][1])) ui = i;
  let up = vecs[ui].slice();
  if (up[1] < 0) up = up.map((v) => -v);
  const ul = Math.hypot(...up) || 1;
  up = up.map((v) => v / ul);
  const tilt = Math.acos(Math.max(-1, Math.min(1, up[1])));
  // Rotation that maps up -> +Y, as a quaternion, then Euler XYZ degrees.
  let axis = [up[2], 0, -up[0]];
  const al = Math.hypot(...axis);
  if (al < 1e-9) {
    process.stdout.write(JSON.stringify({ tiltDeg: 0, euler: [0, 0, 0], up }));
  } else {
    axis = axis.map((v) => v / al);
    const s = Math.sin(tilt / 2), c = Math.cos(tilt / 2);
    const qx = axis[0] * s, qy = axis[1] * s, qz = axis[2] * s, qw = c;
    const ex = Math.atan2(2 * (qw * qx + qy * qz), 1 - 2 * (qx * qx + qy * qy));
    const ey = Math.asin(Math.max(-1, Math.min(1, 2 * (qw * qy - qz * qx))));
    const ez = Math.atan2(2 * (qw * qz + qx * qy), 1 - 2 * (qy * qy + qz * qz));
    const r2d = 180 / Math.PI;
    process.stdout.write(
      JSON.stringify({
        tiltDeg: tilt * r2d,
        euler: [ex * r2d, ey * r2d, ez * r2d],
        up,
      }),
    );
  }
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
