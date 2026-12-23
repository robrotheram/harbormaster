import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRequestKey } from "@/shared/components";
import { request } from "@/shared/http";
import { workKeys } from "@/features/work/api";
import { boardKey } from "./board-api";
import {
  featureKey,
  featureURL,
  type Feature,
  type FeatureBrief,
} from "./feature-api";

export type Change = {
  action: string;
  brief?: FeatureBrief;
  work?: string;
  work_ids?: string[];
  controller?: string;
  note?: string;
  environment?: string;
  revision?: number;
  targets?: Feature["targets"];
  reviews?: Feature["reviews"];
};

export function useChangeFeature(
  project: string,
  feature?: Feature,
  onSaved?: (f: Feature) => void,
) {
  const client = useQueryClient();
  const key = useRequestKey();
  return useMutation({
    mutationFn: (change: Change) =>
      request<Feature>(featureURL(project), {
        id: feature?.id,
        revision: feature?.revision,
        ...change,
        idempotency_key: change.action === "create" ? key(change) : undefined,
      }),
    onSuccess: async (f) => {
      await client.cancelQueries({ queryKey: featureKey(project) });
      client.setQueryData<{
        items: Feature[];
        review_policy?: Feature["review_policy"];
      }>(featureKey(project), (data) => ({
        ...data,
        items: [
          { ...f, review_policy: data?.review_policy },
          ...(data?.items || []).filter((row) => row.id !== f.id),
        ],
      }));
      onSaved?.(f);
    },
    onSettled: () =>
      Promise.all(
        [featureKey(project), boardKey(project), workKeys.list(project)].map(
          (queryKey) => client.invalidateQueries({ queryKey }),
        ),
      ),
  });
}
