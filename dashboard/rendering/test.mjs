import { execFileSync } from "node:child_process";
import { chromium } from "@playwright/test";

execFileSync("go", ["test", "-count=1", "./..."], {
  cwd: import.meta.dirname,
  stdio: "inherit",
  env: {
    ...process.env,
    RENDERING_BROWSER:
      process.env.RENDERING_BROWSER || chromium.executablePath(),
    RENDERING_BUNDLE: "../artifacts/rendering/renderer.js",
  },
});
