// Generates two small test splat files (.ply) in the working folder so you can
// try the tool without real data. Run:  npm run testdata
//
// worldA = a red filled cube, worldB = a blue filled cube. Use the gizmo to
// move/rotate them, then export a merged .spz.

import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { makeTestPly } from "./testgen.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..", "..");
const dir = process.env.SPLAT_DIR
  ? path.resolve(process.env.SPLAT_DIR)
  : path.join(PROJECT_ROOT, "splats");

function cube(color, n = 12, half = 0.6) {
  const splats = [];
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      for (let k = 0; k < n; k++) {
        const x = -half + (2 * half * i) / (n - 1);
        const y = -half + (2 * half * j) / (n - 1);
        const z = -half + (2 * half * k) / (n - 1);
        splats.push({ pos: [x, y, z], color, opacity: 0.95, scale: [0.04, 0.04, 0.04] });
      }
    }
  }
  return splats;
}

await fsp.mkdir(dir, { recursive: true });
const a = makeTestPly(cube([0.85, 0.2, 0.2]));
const b = makeTestPly(cube([0.2, 0.4, 0.95]));
await fsp.writeFile(path.join(dir, "testWorldA.ply"), a);
await fsp.writeFile(path.join(dir, "testWorldB.ply"), b);

console.log(`Wrote testWorldA.ply (${a.length} B) and testWorldB.ply (${b.length} B) to:\n  ${dir}`);
