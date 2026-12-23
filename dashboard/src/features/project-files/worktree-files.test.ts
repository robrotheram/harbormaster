import { QueryClient } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import {
  changeWorktreeFile,
  editLimit,
  filePathError,
  fileText,
} from "./worktree-files";

afterEach(() => vi.unstubAllGlobals());

it("checks protected paths, traversal and the UTF-8 path limit before writing", () => {
  for (const path of [
    "/file",
    "web/../file",
    "web//file",
    "web/./file",
    "web\\.git",
    "web/.git/config",
    "work-requests/a",
    ".env.local",
    "app/.codex/a",
    "é".repeat(257),
  ])
    expect(filePathError(path)).toBeTruthy();
  expect(filePathError("app/.env.example")).toBeUndefined();
  expect(filePathError("src/ui/Page.tsx")).toBeUndefined();
});

it("verifies the exact original bytes and preserves a UTF-8 BOM and CRLF", async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValue(Response.json({ review: {} }));
  vi.stubGlobal("fetch", fetch);
  const original = new Blob(["\uFEFFone\r\n"]);
  await changeWorktreeFile(new QueryClient(), "shop", "work_1", {
    action: "edit",
    path: "app.txt",
    attempt: "attempt_1",
    original,
    text: fileText("two\n", "one\r\n"),
  });
  const [url, init] = fetch.mock.calls[0];
  expect(url).toBe("/ui-api/projects/shop/checkouts/work_1/repository");
  expect(JSON.parse(String(init?.body)).review).toEqual({
    action: "edit",
    path: "app.txt",
    attempt: "attempt_1",
    message: "\uFEFFtwo\r\n",
    version: "e37265189a9c48ed89240b3c30a5cd4eabf813e0a778fce7a3bdf8b2dfe961c6",
  });
});

it("limits the actual number of bytes written, allowing an empty file", async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockImplementation(async () => Response.json({ review: {} }));
  vi.stubGlobal("fetch", fetch);
  const create = (text: string) =>
    changeWorktreeFile(new QueryClient(), "shop", "work_1", {
      action: "create",
      path: "file",
      attempt: "attempt_1",
      text,
    });
  await expect(create("é".repeat(editLimit / 2 + 1))).rejects.toThrow(/1 MiB/);
  await expect(create("a\0b")).rejects.toThrow(/null characters/);
  expect(fetch).not.toHaveBeenCalled();
  await create("");
  expect(JSON.parse(String(fetch.mock.calls[0][1]?.body)).review).toEqual({
    action: "create",
    path: "file",
    attempt: "attempt_1",
    message: "",
  });
});
