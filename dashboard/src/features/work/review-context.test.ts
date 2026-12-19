import { describe, expect, it } from "vitest";
import {
  reportedPaths,
  reviewSuggestions,
  type Thread,
} from "./review-context";

describe("review handoff", () => {
  const files = [
    "src/server.ts",
    "tests/server.ts",
    "Cargo.toml",
    "docs/test plan.md",
  ].map((path) => ({ path }));
  it("matches paths in report order and skips ambiguous names and unrelated paths", () => {
    expect(
      reportedPaths(
        files,
        "server.ts and missing.ts. Changed Cargo.toml, `./docs/test plan.md` and `src/server.ts:52`. See Cargo.toml.",
      ),
    ).toEqual(["Cargo.toml", "docs/test plan.md", "src/server.ts"]);
  });
  it("only suggests current open comments with their original location", () => {
    const note: Thread = {
      id: "note",
      attempt: "run",
      path: "src/server.ts",
      version: "a",
      line: { start: 4, end: 6, side: "before" },
      messages: [{ author: "operator", text: "Keep the check", at: "" }],
    };
    expect(
      reviewSuggestions(
        [
          note,
          { ...note, resolved_by: "operator" },
          { ...note, version: "b" },
          { ...note, path: "missing.ts" },
          { ...note, attempt: "older" },
          { ...note, path: undefined, line: undefined, version: undefined },
        ],
        "run",
        "a",
        files,
      ),
    ).toEqual(["src/server.ts · Old L4–6 — Keep the check", "Keep the check"]);
  });
});
