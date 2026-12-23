import { expect, it } from "vitest";
import { reviewFocus } from "./review-focus";
import type { Thread } from "./review-context";

const revision = { attempt: "run", version: "current" };
const defaults = { ...revision, agentReply: "", viewed: [], threads: [] };
const file = (path: string) => ({ path, status: "M" });
const note: Thread = {
  ...revision,
  id: "one",
  path: "scene.webp",
  messages: [{ author: "operator", text: "Check the image", at: "" }],
};

it("puts conflicts, blockers and open discussions first, even on viewed assets", () => {
  const files = ["app.js", "photo.png", "scene.webp", "index.html"].map(file);
  const viewed = files.map((f) => f.path);
  expect(
    reviewFocus({
      ...defaults,
      files,
      viewed,
      conflicts: ["index.html", "absent.txt"],
      threads: [
        { ...note, blocking: true },
        { ...note, id: "two" },
        { ...note, id: "three", path: "photo.png" },
      ],
    }),
  ).toEqual([
    { path: "index.html", reason: "Merge conflict" },
    { path: "scene.webp", reason: "Blocking comment" },
    { path: "photo.png", reason: "Unresolved comments" },
  ]);
  expect(viewed).toEqual(["app.js", "photo.png", "scene.webp", "index.html"]);
});

it("does not anchor stale, resolved, missing or general comments to the current diff", () => {
  const files = [file("scene.webp")];
  const threads = [
    { ...note, version: "old", blocking: true },
    { ...note, attempt: "previous" },
    { ...note, resolved_by: "maya" },
    { ...note, version: undefined },
    { ...note, path: "other.png" },
    { ...note, path: undefined },
  ];
  expect(reviewFocus({ ...defaults, files, threads })).toEqual([]);
  expect(
    reviewFocus({ ...defaults, files, threads, version: undefined }),
  ).toEqual([]);
});

it("limits even a large diff to five starting points, without reordering it", () => {
  const files = [
    ...Array.from({ length: 500 }, (_, i) => file(`src/file-${i}.ts`)),
    { path: "old.go", status: "D" },
    file("db/migrations/035.sql"),
    file(".github/workflows/deploy.yml"),
    file("src/permissions.ts"),
  ];
  expect(
    reviewFocus({ ...defaults, files, agentReply: "See file-498.ts." }),
  ).toEqual([
    { path: "src/permissions.ts", reason: "Check access rules" },
    { path: ".github/workflows/deploy.yml", reason: "Build or deployment" },
    { path: "db/migrations/035.sql", reason: "Check compatibility" },
    { path: "old.go", reason: "Deleted" },
    { path: "src/file-498.ts", reason: "Mentioned by the agent" },
  ]);
  expect(files[0].path).toBe("src/file-0.ts");
});

it("keeps code ahead of ordinary assets, tests and dependency churn", () => {
  const files = [
    "vendor/auth.go",
    "models.generated.ts",
    "assets/font.woff2",
    "package-lock.json",
    "Cargo.lock",
    "scene.webp",
    "test/app.js",
    "app.css",
    "src/app.js",
    "src/admin.ts",
  ].map(file);
  expect(
    reviewFocus({
      ...defaults,
      files,
      viewed: ["src/admin.ts"],
      agentReply: "Tested app.js and scene.webp. See missing.ts.",
    }),
  ).toEqual([
    { path: "app.css", reason: "Check behavior" },
    { path: "src/app.js", reason: "Check behavior" },
    { path: "test/app.js", reason: "Check tests" },
    { path: "scene.webp", reason: "Mentioned by the agent" },
  ]);
});

it("updates the reasons without moving the reviewer when a thread is resolved", () => {
  const files = [file("app.js"), file("scene.webp")];
  const rows = reviewFocus({
    ...defaults,
    ...revision,
    files,
    threads: [note],
  });
  const paths = rows.map((r) => r.path);
  const next = reviewFocus({
    ...defaults,
    ...revision,
    files,
    paths,
    threads: [
      { ...note, resolved_by: "maya" },
      { ...note, path: "app.js", blocking: true },
    ],
    viewed: ["scene.webp"],
  });
  expect(next).toEqual([
    { path: "scene.webp", reason: "Selected file" },
    { path: "app.js", reason: "Blocking comment" },
  ]);
});
