import { expect, it } from "vitest";
import type { Feature } from "./feature-api";
import {
  fileKey,
  matchingPatch,
  reviewOrder,
  reviewPrompt,
  type ReviewFile,
} from "./feature-review-focus.model";

const file: ReviewFile = {
  repository: "API",
  work_id: "work_api",
  path: "src/retry.ts",
  status: "M",
  fingerprint: "a1",
};
const feature: Feature = {
  id: "reservation",
  title: "Reserve a bike",
  project_id: "bike",
  updated_at: "",
  revision: 4,
  brief: 2,
  stage: "testing",
  risk: "shared",
  owner: "maya",
  reviewer: "sam",
  services: ["API"],
  contracts: ["api.proto"],
  test_services: [],
  work_ids: ["work_api"],
  example: "Only one rider gets the bike.",
  history: [
    {
      action: "fail",
      note: "Superseded refund issue",
      actor: "sam",
      brief: 1,
      candidate: 1,
      at: "",
    },
    {
      action: "fail",
      note: "Check retry.ts again",
      actor: "sam",
      brief: 2,
      candidate: 2,
      at: "",
    },
  ],
  snapshot: {
    number: 3,
    brief: 2,
    attempts: { work_api: "attempt_1" },
    versions: { work_api: "v3" },
    test_plan: "Simultaneously request the last bike.",
    environment: "https://private.example.org",
    repositories: [
      { name: "API", tree: "abcd", target: "main", changed: true },
    ],
    evidence: {
      files: [
        { ...file, path: "generated/types.ts" },
        { ...file, path: "api.proto" },
        { ...file, path: "test/retry.test.ts" },
        { ...file, path: "api/extra.go", repository: "other" },
        file,
      ],
    },
  },
};
it("puts out-of-scope edits, the failed example and named contracts before generated files", () => {
  const ordered = reviewOrder(feature);
  expect(ordered.map((row) => row.file.path)).toEqual([
    "api/extra.go",
    "src/retry.ts",
    "api.proto",
    "test/retry.test.ts",
    "generated/types.ts",
  ]);
  expect(fileKey(file)).not.toEqual(
    fileKey({ ...file, work_id: "work_other" }),
  );
  expect(fileKey(file)).not.toEqual(fileKey({ ...file, repository: "Web" }));
  expect(reviewOrder({ ...feature, snapshot: undefined })).toEqual([]);
});
it("rejects stale, missing, wrong-file and binary evidence", () => {
  const response = {
    files: [file],
    version: "v3",
    patch: "@@ -1 +1 @@\n-left\n+right",
  };
  expect(matchingPatch(file, "v3", response)?.patch).toEqual(response.patch);
  expect(matchingPatch(file, "old", response)).toBeUndefined();
  expect(matchingPatch(file, "v3", { ...response, files: [] })).toBeUndefined();
  expect(
    matchingPatch({ ...file, fingerprint: "different" }, "v3", response),
  ).toBeUndefined();
  expect(
    matchingPatch({ ...file, path: "other.ts" }, "v3", response),
  ).toBeUndefined();
  expect(
    matchingPatch(file, "v3", {
      ...response,
      patch: "Binary files a and b differ",
    }),
  ).toBeUndefined();
});
it("bounds Unicode excerpts and omits unrelated and private context", () => {
  const patch = {
    path: file.path,
    work_id: file.work_id,
    patch: "é🚲".repeat(60000),
    truncated: true,
  };
  const prompt = reviewPrompt(
    feature,
    [patch, patch, patch],
    "What if the first reply is lost?",
  );
  expect(new TextEncoder().encode(prompt).length).toBeLessThan(61000);
  expect(prompt).toContain(feature.example);
  expect(prompt).toContain("Check retry.ts again");
  expect(prompt).toContain("the first reply is lost");
  expect(prompt).toContain("Excerpt ends here");
  expect(prompt).not.toMatch(/Superseded|private|\uFFFD/);
});
