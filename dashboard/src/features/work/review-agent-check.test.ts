import { expect, it } from "vitest";
import {
  matchingPatch,
  matchingTaskPatch,
} from "@/features/delivery/feature-review-focus.model";
import { taskReviewPrompt } from "./review-agent-check.model";

const file = { work_id: "work_one", path: "client/checkout.ts" };
const response = {
  version: "reviewed",
  files: [
    { path: file.path, status: "M" },
    { path: "other.ts", status: "A" },
  ],
  patch: "@@ -11 +11 @@\n-reserve()\n+reserveOnce()",
};

it("requires the selected version, path and text patch even without file fingerprints", () => {
  expect(matchingTaskPatch(file, "reviewed", response)).toEqual({
    ...file,
    patch: response.patch,
    truncated: false,
  });
  expect(matchingTaskPatch(file, "newer", response)).toBeUndefined();
  expect(
    matchingTaskPatch({ ...file, path: "stale.ts" }, "reviewed", response),
  ).toBeUndefined();
  for (const patch of [
    "  ",
    "Binary files old and new differ",
    "diff --git a/a b/a\nGIT binary patch\nliteral 27",
  ]) {
    expect(
      matchingTaskPatch(file, "reviewed", { ...response, patch }),
    ).toBeUndefined();
  }
  // Feature snapshots always require the captured fingerprint.
  expect(
    matchingPatch(
      { ...file, status: "M", repository: "", fingerprint: "" },
      "reviewed",
      response,
    ),
  ).toBeUndefined();
});

it("prepares an advisory task from selected evidence, with no other file names or context", () => {
  const patch = matchingTaskPatch(file, "reviewed", response)!;
  const question = "Can a retry book twice?";
  const prompt = taskReviewPrompt([patch], question);
  expect(prompt).toContain(question);
  expect(prompt).toContain(file.path);
  expect(prompt).toContain(response.patch);
  expect(prompt).not.toContain("other.ts");
  expect(prompt).toContain("running app");
  expect(prompt).toContain("unverified checks");
  expect(prompt).toContain("Do not use tools");
  expect(taskReviewPrompt([], question)).toBe("");
  expect(taskReviewPrompt(Array(4).fill(patch), question)).toBe("");
});

it("marks truncated patches and bounds Unicode excerpts for three files", () => {
  const patches = [1, 2, 3].map((index) => ({
    ...file,
    path: "part" + index + ".ts",
    patch: "a" + "🚲".repeat(40000),
    truncated: true,
  }));
  const prompt = taskReviewPrompt(patches, "");
  expect(new TextEncoder().encode(prompt).length).toBeLessThan(61000);
  expect(prompt).not.toContain("\uFFFD");
  expect(prompt.match(/\[Excerpt ends here\]/g)).toHaveLength(3);
  for (const patch of patches)
    expect(prompt).toContain(JSON.stringify(patch.path) + " (truncated)");
});
