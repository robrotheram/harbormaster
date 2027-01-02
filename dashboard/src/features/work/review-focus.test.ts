import { expect, it } from "vitest";
import { reviewFocus, reviewPriorities } from "./review-focus";
import type { Thread } from "./review-context";
import type { Feature } from "../delivery/feature-api";

const revision = { attempt: "run", version: "current" };
const defaults = { ...revision, threads: [] };
const file = (path: string) => ({ path, status: "M" });
const note: Thread = {
  ...revision,
  id: "one",
  path: "scene.webp",
  messages: [{ author: "operator", text: "Check the image", at: "" }],
};
const feature = {
  brief: 2,
  services: ["api"],
  contracts: ["See `api/contract.md` and `api/foo.ts`"],
  history: [
    { action: "fail", brief: 2, note: "Reproduce in `api/foo.ts` and foo.go." },
    { action: "fail", brief: 1, note: "Deleted old.go." },
  ],
} as Feature;
const compact = (rows: ReturnType<typeof reviewFocus>) =>
  rows.map(({ path, rating, reason }) => [path, rating, reason]);

it("keeps open concerns ahead of routine changes even on viewed assets", () => {
  const files = [
    "app.js",
    "photo.png",
    "scene.webp",
    "index.html",
    "package-lock.json",
    "config.env",
    "vendor/auth.go",
  ].map(file);
  const viewed = files.map((f) => f.path);
  const priorities = reviewPriorities({
    ...defaults,
    files,
    conflicts: ["index.html", "absent.txt"],
    threads: [
      { ...note, blocking: true },
      { ...note, id: "two" },
      { ...note, id: "three", path: "photo.png" },
    ],
    findings: [
      {
        type: "Dependency",
        severity: "Critical",
        change: "New",
        path: "package-lock.json",
      },
      {
        type: "Secret",
        severity: "Low",
        change: "New",
        path: "config.env",
        line: 6,
      },
      {
        type: "Configuration",
        severity: "High",
        change: "New",
        path: "vendor/auth.go",
      },
    ],
  });
  expect(compact(reviewFocus(priorities, viewed))).toEqual([
    ["index.html", 2, "Merge conflict"],
    ["scene.webp", 1, "Blocking comment"],
    ["package-lock.json", 5, "New Critical vulnerability"],
    ["config.env", 5, "Possible secret added on line 6"],
    ["photo.png", 1, "Unresolved comments"],
  ]);
  expect(priorities.get("vendor/auth.go")?.rating).toBe(4);
  expect(priorities.get("config.env")?.line).toBe(6);
  expect(viewed).toEqual(files.map((f) => f.path));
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
  for (const version of ["current", undefined])
    expect(
      reviewFocus(
        reviewPriorities({ ...defaults, files, threads, version }),
        [],
      ),
    ).toEqual([]);
});

it("does not pad a shortlist or change the order of the original diff", () => {
  const files = [
    ...Array.from({ length: 500 }, (_, i) => file(`src/file-${i}.ts`)),
    { path: "old.go", status: "D" },
    file("db/migrations/035.sql"),
    file(".github/workflows/deploy.yml"),
    file("src/permissions.ts"),
  ];
  expect(
    compact(reviewFocus(reviewPriorities({ ...defaults, files }), [])),
  ).toEqual([
    ["old.go", 3, "Source file deleted"],
    ["db/migrations/035.sql", 3, "Check compatibility"],
    [".github/workflows/deploy.yml", 3, "Build or deployment"],
    ["src/permissions.ts", 3, "Check access rules"],
  ]);
  expect(files[0].path).toBe("src/file-0.ts");
});

it("offers just one ordinary source fallback, and none for routine changes alone", () => {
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
  const priorities = reviewPriorities({ ...defaults, files });
  expect(compact(reviewFocus(priorities, ["app.css"]))).toEqual([
    ["src/app.js", 2, "Application code changed"],
  ]);
  expect(
    reviewFocus(priorities, ["app.css", "src/app.js", "src/admin.ts"]),
  ).toEqual([]);
});

it("updates reasons without moving the reviewer when a thread is resolved", () => {
  const files = [file("auth.js"), file("scene.webp")];
  const rows = reviewFocus(
    reviewPriorities({ ...defaults, files, threads: [note] }),
    [],
  );
  const paths = rows.map((r) => r.path);
  const next = reviewFocus(
    reviewPriorities({
      ...defaults,
      files,
      threads: [
        { ...note, resolved_by: "maya" },
        { ...note, path: "auth.js", blocking: true },
      ],
    }),
    ["scene.webp"],
    paths,
  );
  expect(compact(next)).toEqual([
    ["scene.webp", 1, "Asset changed"],
    ["auth.js", 3, "Blocking comment"],
  ]);
  expect(next[1].reasons).toEqual(["Blocking comment", "Check access rules"]);
});

it("uses the strongest evidence once, with directory boundaries and exact repository rules", () => {
  const paths = [
    "payments/key.env",
    "payments/index.go",
    "payments-old/index.go",
    "payments.go",
  ];
  const priorities = reviewPriorities({
    ...defaults,
    multiple: true,
    files: [
      ...paths.map((path) => ({ ...file("api/" + path), repo: "api" })),
      { ...file("web/payments/index.go"), repo: "web" },
    ],
    rules: [
      { repo: "api", path: "payments/", priority: 4 },
      { repo: "api", path: "payments/index.go", priority: 5 },
      { repo: "api", path: "payments.go", priority: 3 },
    ],
    findings: [
      {
        type: "Secret",
        change: "New",
        severity: "Unknown",
        path: "api/payments/key.env",
      },
      {
        type: "Secret",
        change: "New",
        severity: "Unknown",
        path: "api/payments/key.env",
      },
      {
        type: "Dependency",
        change: "Existing",
        severity: "Critical",
        path: "api/payments-old/index.go",
      },
      {
        type: "Configuration",
        change: "Fixed",
        severity: "Critical",
        path: "api/payments-old/index.go",
      },
    ],
    threads: [{ ...note, path: "web/payments/index.go" }],
  });
  expect(compact(reviewFocus(priorities, []))).toEqual([
    ["api/payments/key.env", 5, "Possible secret added"],
    ["api/payments/index.go", 5, "Project priority for payments/index.go"],
    ["web/payments/index.go", 2, "Unresolved comments"],
    ["api/payments.go", 3, "Project priority for payments.go"],
  ]);
  expect(priorities.get("api/payments/key.env")?.reasons).toEqual([
    "Possible secret added",
    "Project priority for payments/",
  ]);
  expect(priorities.get("api/payments-old/index.go")?.rating).toBe(2);
});

it("uses shared failed test feedback for the same brief and unambiguous contract references", () => {
  const files = [
    "web/app.ts",
    "api/foo.ts",
    "api/contract.md",
    "api/a/foo.go",
    "api/b/foo.go",
    "api/old.go",
  ].map((path) => ({ ...file(path), repo: path.split("/")[0] }));
  const priorities = reviewPriorities({
    ...defaults,
    files,
    feature,
    multiple: true,
  });
  expect(compact(reviewFocus(priorities, []))).toEqual([
    ["api/foo.ts", 4, "Named in the failed test"],
    ["web/app.ts", 4, "Repository marked unchanged"],
    ["api/contract.md", 3, "Named in the feature contract"],
  ]);
  expect(priorities.get("api/foo.ts")?.related).toEqual(["api/contract.md"]);
});

it("pairs tests in both directions, but ignores ambiguous hints, deleted tests, missing stats and incomplete file lists", () => {
  const large = { ...file("src/reserve.ts"), added: 40, deleted: 60 };
  const test = file("tests/reserve.test.ts");
  const reason = "100 lines changed, no matching test changed";
  const paired = reviewPriorities({
    ...defaults,
    files: [large, test, file("pkg.go"), file("pkg_test.go")],
  });
  expect(paired.get(large.path)).toMatchObject({
    rating: 2,
    related: [test.path],
  });
  expect(paired.get(test.path)?.related).toEqual([large.path]);
  expect(paired.get("pkg_test.go")?.related).toEqual(["pkg.go"]);
  const deleted = reviewPriorities({
    ...defaults,
    files: [large, { ...test, status: "D" }],
  });
  expect(deleted.get(test.path)?.rating).toBe(3);
  expect(deleted.get(large.path)?.reason).toBe(reason);
  const ambiguous = reviewPriorities({
    ...defaults,
    files: [large, file("other/reserve.ts"), file("specs/reserve.spec.ts")],
  });
  expect(ambiguous.get(large.path)).toMatchObject({ rating: 2, related: [] });
  expect(
    reviewPriorities({ ...defaults, files: [large], truncated: true }).get(
      large.path,
    )?.rating,
  ).toBe(2);
  expect(
    reviewPriorities({
      ...defaults,
      files: [{ ...large, added: undefined }],
    }).get(large.path)?.rating,
  ).toBe(2);
  const differentRepos = reviewPriorities({
    ...defaults,
    files: [
      { ...large, repo: "api" },
      { ...test, repo: "web" },
    ],
  });
  expect(differentRepos.get(large.path)).toMatchObject({ reason, related: [] });
  expect(
    reviewPriorities({ ...defaults, files: [{ ...large, status: "" }] }).get(
      large.path,
    )?.rating,
  ).toBeUndefined();
});

it("applies the project minimum across repositories without lowering stronger signals", () => {
  const priorities = reviewPriorities({
    ...defaults,
    multiple: true,
    files: [
      file("README.md"),
      { ...file("web/app.ts"), repo: "web" },
      { ...file("api/login.go"), repo: "api" },
    ],
    rules: [
      { repo: "", path: ".", priority: 4 },
      { repo: "api", path: "login.go", priority: 5 },
    ],
  });
  expect(priorities.get("README.md")?.rating).toBe(4);
  expect(priorities.get("web/app.ts")?.rating).toBe(4);
  expect(priorities.get("api/login.go")?.rating).toBe(5);
});
