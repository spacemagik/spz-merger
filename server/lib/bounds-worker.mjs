// Computes the axis-aligned bounding box (of splat centers) for one .spz file
// and prints it as JSON to stdout. Run as a child process so the parsing of
// tens of millions of splats never blocks the main server event loop.
import { SpzReader } from "@sparkjsdev/spark";
import fsp from "node:fs/promises";

const file = process.argv[2];
if (!file) {
  console.error("usage: bounds-worker.mjs <file.spz>");
  process.exit(2);
}

try {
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
  if (!Number.isFinite(minX)) throw new Error("No finite splat centers found");
  process.stdout.write(
    JSON.stringify({
      count: reader.numSplats,
      min: [minX, minY, minZ],
      max: [maxX, maxY, maxZ],
    }),
  );
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
