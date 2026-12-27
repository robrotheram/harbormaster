import { afterEach, expect, it, vi } from "vitest";
import { reviewStorage, sinceReview } from "./review-focus-progress";

const file = (path: string, id: string) => ({
  path,
  status: "M",
  fingerprint: id.repeat(64),
});
const review = {
  version: "a".repeat(64),
  files: [file("private-name.txt", "b"), file("main.ts", "c")],
};
const task = JSON.stringify(["a", "task"]);
afterEach(() => vi.unstubAllGlobals());
it("keeps one bounded digest comparison per task and rating settings per person", () => {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    setItem: (key: string, value: string) => values.set(key, value),
    getItem: (key: string) => values.get(key),
  });
  const store = reviewStorage("maya", true);
  store.save(task, review, new Set(["private-name.txt"]));
  store.setRatings(false);
  expect([...values.values()].join("")).not.toMatch(/private-name|main\.ts/);
  expect(reviewStorage("maya", true).showRatings()).toBe(false);
  expect(reviewStorage("pat", true).showRatings()).toBe(true);
  expect(reviewStorage("pat", true).load(task)).toBeUndefined();
  const prior = store.load(task);
  expect(prior?.viewed).toEqual(["b".repeat(64)]);
  expect(sinceReview(review, prior)).toBeUndefined();
  const later = {
    version: "d".repeat(64),
    files: [
      review.files[0],
      { ...file("main.ts", "e"), status: "D" },
      file("new.go", "f"),
    ],
  };
  expect(sinceReview(later, prior)).toEqual(new Set(["main.ts", "new.go"]));
  expect(sinceReview({ ...later, truncated: true }, prior)).toBeUndefined();
  expect(
    sinceReview({ ...later, files: [file("old.ts", "x")] }, prior),
  ).toBeUndefined();
  store.save(task, later, new Set());
  expect(store.load(task)?.version).toBe(later.version);
  for (let index = 0; index < 30; index++)
    store.save(String(index), review, new Set());
  expect(store.load(task)).toBeUndefined();
  expect(store.load("29")).toBeDefined();
});
it("retains memory progress without browser storage and never compares incomplete revisions", () => {
  vi.stubGlobal("localStorage", {
    setItem: () => {
      throw new Error();
    },
    getItem: () => {
      throw new Error();
    },
  });
  const store = reviewStorage("offline", true);
  store.setRatings(false);
  store.save(task, { ...review, truncated: true }, new Set(["main.ts"]));
  const restored = reviewStorage("offline", true);
  expect(restored.showRatings()).toBe(false);
  expect(restored.load(task)?.viewed).toEqual(["c".repeat(64)]);
  expect(restored.load(task)?.fingerprints).toBeUndefined();
  expect(
    sinceReview({ ...review, version: "d".repeat(64) }, restored.load(task)),
  ).toBeUndefined();
});
