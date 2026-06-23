// Generates a minimal standard 3DGS .ply (SH degree 0) for testing the export pipeline.
// Fields: x,y,z, f_dc_0..2, opacity, scale_0..2, rot_0..3  (all float32, little-endian)

const FIELDS = [
  "x", "y", "z",
  "f_dc_0", "f_dc_1", "f_dc_2",
  "opacity",
  "scale_0", "scale_1", "scale_2",
  "rot_0", "rot_1", "rot_2", "rot_3",
];

export function makeTestPly(splats) {
  // splats: array of { pos:[x,y,z], color:[r,g,b] (0..1), opacity:0..1, scale:[sx,sy,sz], quat:[x,y,z,w] }
  const header =
    "ply\n" +
    "format binary_little_endian 1.0\n" +
    `element vertex ${splats.length}\n` +
    FIELDS.map((f) => `property float ${f}`).join("\n") +
    "\nend_header\n";

  const headerBytes = new TextEncoder().encode(header);
  const body = new Float32Array(splats.length * FIELDS.length);
  const SH_C0 = 0.28209479177387814; // convert linear color -> f_dc

  let o = 0;
  for (const s of splats) {
    const [x, y, z] = s.pos;
    const [r, g, b] = s.color;
    const op = s.opacity ?? 1;
    const [sx, sy, sz] = s.scale ?? [0.05, 0.05, 0.05];
    const [qx, qy, qz, qw] = s.quat ?? [0, 0, 0, 1];
    body[o++] = x; body[o++] = y; body[o++] = z;
    body[o++] = (r - 0.5) / SH_C0;
    body[o++] = (g - 0.5) / SH_C0;
    body[o++] = (b - 0.5) / SH_C0;
    body[o++] = Math.log(op / (1 - op)); // inverse sigmoid -> stored opacity logit
    body[o++] = Math.log(sx); body[o++] = Math.log(sy); body[o++] = Math.log(sz); // log scale
    body[o++] = qw; body[o++] = qx; body[o++] = qy; body[o++] = qz; // 3DGS stores rot as w,x,y,z
  }

  const out = new Uint8Array(headerBytes.length + body.byteLength);
  out.set(headerBytes, 0);
  out.set(new Uint8Array(body.buffer), headerBytes.length);
  return out;
}
