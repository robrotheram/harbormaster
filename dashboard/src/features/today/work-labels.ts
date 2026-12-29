import { profileNames } from "@/features/work/profiles";
import { label } from "@/shared/format";
import type { PersonalItem } from "./api";

export function workReference(item: PersonalItem, project: string) {
  return project + " #" + (item.number || item.id.slice(-7));
}

export function profileLabel(profile: PersonalItem["profile"]) {
  return profile === "research" || profile === "digest"
    ? label(profile)
    : profileNames[profile];
}
