import { defineConfig } from "vite";

// One portable file, independent of the dashboard entry, CSS and HTTP client.
export default defineConfig({
  publicDir: false,
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    outDir: "artifacts/rendering",
    lib: {
      entry: "rendering/desktop.tsx",
      name: "HarborRendering",
      formats: ["iife"],
      fileName: () => "renderer.js",
    },
  },
});
