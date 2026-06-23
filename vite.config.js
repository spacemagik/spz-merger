import { defineConfig } from "vite";

export default defineConfig({
  server: {
    fs: { allow: [".."] },
  },
  // Spark ships WASM/workers; let it load as-is rather than being pre-bundled.
  optimizeDeps: {
    exclude: ["@sparkjsdev/spark"],
  },
  worker: {
    format: "es",
  },
});
