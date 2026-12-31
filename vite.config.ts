import { defineConfig } from "vitest/config";

export default defineConfig({
  base: "./",
  assetsInclude: ["**/*.bin"],
  worker: { format: "es" },
  build: { target: "es2022", chunkSizeWarningLimit: 1200 },
  test: { testTimeout: 60000 },
});
