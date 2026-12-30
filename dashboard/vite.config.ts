import { defineConfig } from "vite";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";

const proxyTarget =
  process.env.WORKBENCH_PROXY_TARGET || "http://127.0.0.1:8080";

export default defineConfig({
  base: "/app/",
  resolve: {
    alias: {
      // The package's /blocking export targets Node. Our dedicated worker
      // needs the synchronous browser bindings to service random-access reads.
      "duckdb-browser-blocking": new URL(
        "./node_modules/@duckdb/duckdb-wasm/dist/duckdb-browser-blocking.mjs",
        import.meta.url,
      ).pathname,
      "@rendering": new URL("./rendering", import.meta.url).pathname,
      "@": new URL("./src", import.meta.url).pathname,
    },
  },
  plugins: [react(), tailwindcss()],
  // Keep small fonts as same-origin files; production CSP disallows data: fonts.
  build: { outDir: "dist", sourcemap: false, assetsInlineLimit: 0 },
  server: {
    // Preserve the browser Host so the trusted ingress can enforce matching Origin.
    proxy: {
      "/auth": { target: proxyTarget, changeOrigin: false },
      "/ui-api": { ws: true, target: proxyTarget, changeOrigin: false },
      "/dashboard-api": { target: proxyTarget, changeOrigin: false },
    },
  },
});
