import { featureURL, type Feature } from "@/features/delivery/feature-api";
import { workApi, type AgentModel } from "@/features/work/api";
import type { WorkProfile } from "@/features/work/profiles";
import { APIError, request } from "@/shared/http";
import { attachWork } from "./api";

export function buildScope(project: string, space?: string, feature?: string) {
  return "build:" + [project, space, feature].join(":");
}

export function workspaceName(prompt: string) {
  const first = prompt
    .trim()
    .split(/[\r\n]/)[0]
    .replace(/\p{Cc}/gu, " ")
    .trim();
  return Array.from(first).slice(0, 100).join("") || "New workspace";
}

// Keep these receipts with the private draft. A failed attachment or send
// can be retried without allocating a second worktree.
export type BuildReceipt = {
  createKey: string;
  spaceId: string;
  workspace: string;
  kind: WorkProfile;
  selection?: AgentModel;
  work?: string;
  attached?: boolean;
  linkedRevision?: number;
  sendKey?: string;
  instruction?: string;
};

export async function launchBuild(
  project: string,
  receipt: BuildReceipt,
  name: string | undefined,
  instruction: string,
  feature: Feature | undefined,
  save: (receipt: BuildReceipt) => void,
) {
  if (
    feature &&
    (feature.project_id !== project || receipt.kind !== "software")
  )
    throw new APIError("NOT_FOUND_OR_FORBIDDEN", 403);
  const retryLink = receipt.attached && !receipt.linkedRevision;
  let work = receipt.work;
  if (!work) {
    const item = await workApi.create(
      {
        project_id: project,
        workspace_id: receipt.workspace,
        kind: receipt.kind,
        empty_thread: true,
        ...receipt.selection,
      },
      receipt.createKey,
    );
    if (
      !item.id ||
      item.project_id !== project ||
      item.kind !== receipt.kind ||
      (item.chat_access && item.chat_access !== "owner") ||
      (receipt.workspace && receipt.workspace !== item.workspace_id)
    )
      throw new APIError("NOT_FOUND_OR_FORBIDDEN", 403);
    work = item.id;
    receipt = { ...receipt, work };
    save(receipt);
  }
  if (!receipt.attached) {
    const group = await attachWork(project, {
      id: receipt.spaceId,
      name,
      work,
    });
    if (group.id !== receipt.spaceId || !group.work_ids.includes(work))
      throw new APIError("INVALID_RESPONSE", 502);
    receipt = { ...receipt, attached: true };
    save(receipt);
  }
  if (!instruction.trim()) return work;

  // Resolve an uncertain response before attempting to link the same work again.
  if (feature && retryLink && !feature.work_ids.includes(work)) {
    const featureId = feature.id;
    const result = await request<{ items: Feature[] }>(featureURL(project));
    const current = result.items.find((f) => f.id === featureId);
    if (
      current?.project_id !== project ||
      current.brief !== feature.brief ||
      !["draft", "building", "changes_requested"].includes(current.stage)
    )
      throw new APIError("FEATURE_CHANGED", 409);
    feature = current;
  }
  // Link before dispatch so a failure cannot launch an unscoped feature run.
  if (
    feature &&
    !feature.work_ids.includes(work) &&
    (!receipt.linkedRevision || feature.revision > receipt.linkedRevision)
  ) {
    const linked = await request<Feature>(featureURL(project), {
      id: feature.id,
      revision: feature.revision,
      action: "link",
      work,
    });
    if (
      linked.id !== feature.id ||
      linked.project_id !== project ||
      !linked.work_ids.includes(work)
    )
      throw new APIError("FEATURE_CHANGED", 409);
    receipt = { ...receipt, linkedRevision: linked.revision };
    save(receipt);
  }

  const key =
    receipt.instruction === instruction && receipt.sendKey
      ? receipt.sendKey
      : crypto.randomUUID();
  save({ ...receipt, sendKey: key, instruction });
  const attempt = await workApi.continue(
    project,
    work,
    instruction,
    "",
    key,
    receipt.selection,
  );
  if (!attempt.id || attempt.work_item_id !== work || !attempt.workspace_id)
    throw new APIError("INVALID_RESPONSE", 502);
  return work;
}
