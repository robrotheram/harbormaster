import { it, expect } from "vitest";
import { workStage, workStatus, workFinished } from "./stages";
import { workActions } from "./api";
import { stateTone } from "@/shared/format";

it("keeps the available action consistent with the task stage", () => {
  for (const [state, stage, action] of [
    ["draft", "queued", "run"],
    ["planned", "queued", "run"],
    ["in_progress", "running", "run"],
    ["running", "running", "cancel"],
    ["awaiting_review", "review", "review"],
    ["failed", "blocked", "run"],
  ]) {
    expect(workStage(state), state).toBe(stage);
    expect(workActions(state), state).toEqual({
      run: action === "run",
      cancel: action === "cancel",
      review: action === "review",
    });
    expect(workFinished(state), state).toBe(false);
  }
  expect(workStage("future_state")).toBe("blocked");
});

it("keeps closed and accepted outcomes distinct under Done", () => {
  expect(workStatus("closed")).toBe("closed");
  expect(workStatus("completed")).toBe("accepted");
  for (const state of ["closed", "completed", "accepted"]) {
    expect(workFinished(state)).toBe(true);
    expect(workActions(state)).toEqual({
      run: false,
      cancel: false,
      review: false,
    });
  }
  expect(stateTone("completed")).toBe("good");
});
