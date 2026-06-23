// Quick AABB + center for one or more .spz files (diagnostic).
import { SpzReader } from "@sparkjsdev/spark";
import fsp from "node:fs/promises";

for (const file of process.argv.slice(2)) {
  const buf = await fsp.readFile(file);
  const reader = new SpzReader({
    fileBytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
  });
  await reader.parseHeader();
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  await reader.parseSplats((i, x, y, z) => {
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  });
  const f = (n) => n.toFixed(2);
  console.log(`\n${file}`);
  console.log(`  splats: ${reader.numSplats.toLocaleString()}`);
  console.log(`  min: [${f(minX)}, ${f(minY)}, ${f(minZ)}]`);
  console.log(`  max: [${f(maxX)}, ${f(maxY)}, ${f(maxZ)}]`);
  console.log(`  size:[${f(maxX - minX)}, ${f(maxY - minY)}, ${f(maxZ - minZ)}]`);
  console.log(`  center:[${f((minX + maxX) / 2)}, ${f((minY + maxY) / 2)}, ${f((minZ + maxZ) / 2)}]`);
}
