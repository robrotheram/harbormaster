// Package a standalone, offline proposal. Nothing here is an application route.
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import { build } from "vite";

const path = (p) => fileURLToPath(new URL(p, import.meta.url));
const result = await build({
  configFile: false,
  root: path("./"),
  resolve: { alias: { "@": path("../../src") } },
  plugins: [tailwindcss()],
  define: { "process.env.NODE_ENV": '"production"' },
  build: {
    write: false,
    rolldownOptions: {
      onLog(level, log, next) {
        if (log.code !== "MODULE_LEVEL_DIRECTIVE") next(level, log);
      },
    },
    lib: {
      entry: path("review.tsx"),
      formats: ["iife"],
      name: "PriorityReview",
    },
    cssMinify: true,
    reportCompressedSize: false,
  },
});
const { output } = Array.isArray(result) ? result[0] : result;
const script = output.find((item) => item.type === "chunk").code;
const style = output.find((item) => item.fileName.endsWith(".css")).source;
const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>City Bikes · Review priority demo</title>
<style>${style}</style>
</head>
<body><main id="review"></main><script>${script.replaceAll(/<\/script/gi, "<\\/script")}</script></body>
</html>`;
await mkdir(path("../../artifacts/"), { recursive: true });
await writeFile(path("../../artifacts/review-priority.html"), html);
