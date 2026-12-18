// Refresh in isolation so an interrupted registry request cannot corrupt the pins.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const workspace = fileURLToPath(new URL(".", import.meta.url));
const read = (dir, file) => JSON.parse(readFileSync(join(dir, file), "utf8"));
const current = read(workspace, "package.json").dependencies["@openai/codex"];
const candidate = mkdtempSync(join(tmpdir(), "harbormaster-codex-"));
const files = ["package.json", "package-lock.json"];

function refresh() {
  for (const file of files)
    copyFileSync(join(workspace, file), join(candidate, file));
  try {
    execFileSync(
      "npm",
      [
        "install",
        "--package-lock-only",
        "--save-exact",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        "--prefer-online",
        "--fetch-retries=0",
        "--fetch-timeout=8000",
        "@openai/codex@latest",
      ],
      { cwd: candidate, timeout: 30000, stdio: "pipe" },
    );
  } catch {
    console.warn(`Codex update unavailable. Keeping ${current}.`);
    return;
  }

  const version = read(candidate, "package.json").dependencies["@openai/codex"];
  if (
    !/^\d+\.\d+\.\d+$/.test(version) ||
    version.localeCompare(current, "en", { numeric: true }) <= 0
  ) {
    console.log(`Keeping Codex ${current}.`);
    return;
  }
  // Both Linux targets must be available for the offline provider installer.
  const { packages } = read(candidate, "package-lock.json");
  for (const suffix of ["", "-linux-x64", "-linux-arm64"]) {
    const entry = packages["node_modules/@openai/codex" + suffix];
    if (
      entry?.version !== version + suffix ||
      !entry.integrity?.startsWith("sha512-") ||
      !entry.resolved?.startsWith("https://registry.npmjs.org/")
    ) {
      console.warn(`Incomplete Codex ${version} release. Keeping ${current}.`);
      return;
    }
  }
  for (const file of files)
    copyFileSync(join(candidate, file), join(workspace, file));
  console.log(`Updated Codex from ${current} to ${version}.`);
}

try {
  refresh();
} finally {
  rmSync(candidate, { recursive: true, force: true });
}
