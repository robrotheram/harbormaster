import type { FeatureBrief } from "./feature-api";

// Treat edit/test scope as one choice so the same service cannot end up
// in both sets. A published design must keep its own revision, too.
const groups = [
  { label: "Outcome", keys: ["title"] },
  { label: "Example", keys: ["example"] },
  { label: "Out of scope", keys: ["exclusions"] },
  { label: "Service scope", keys: ["services", "test_services"] },
  { label: "Shared contracts", keys: ["contracts"] },
  { label: "Owner", keys: ["owner"] },
  { label: "Risk", keys: ["risk"] },
  { label: "Tester", keys: ["reviewer"] },
  { label: "Design plan", keys: ["design", "design_revision"] },
] as const;

export type BriefField = (typeof groups)[number]["keys"][0];
export type BriefChoices = Partial<Record<BriefField, "mine" | "latest">>;

export function mergeBrief(
  base: FeatureBrief,
  draft: FeatureBrief,
  latest: FeatureBrief,
  choices: BriefChoices,
  canManage: boolean,
) {
  const merged = { ...latest };
  const changes = [];
  const locked = !canManage && latest.risk !== "local";
  for (const { label, keys } of groups) {
    const field = keys[0];
    const values = (brief: FeatureBrief) =>
      JSON.stringify(keys.map((key) => brief[key]));
    const mine = values(draft);
    const theirs = values(latest);
    if (mine === theirs) continue;
    const original = values(base);
    const restricted =
      locked &&
      (field === "risk" || (field === "reviewer" && !!latest.reviewer));
    const conflict = mine !== original && (theirs !== original || restricted);
    const choice = conflict
      ? restricted && choices[field] === "mine"
        ? undefined
        : choices[field]
      : mine === original
        ? "latest"
        : "mine";
    if (choice === "mine") {
      for (const key of keys) Object.assign(merged, { [key]: draft[key] });
    }
    changes.push({ label, field, choice, conflict, restricted });
  }
  return { merged, changes, ready: changes.every(({ choice }) => !!choice) };
}
