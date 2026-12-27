import { useState } from "react";
import {
  skipToken,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { useUserSession } from "@/features/auth/session";
import { AgentReviewResult } from "@/features/delivery/agent-review";
import { matchingTaskPatch } from "@/features/delivery/feature-review-focus.model";
import { repositoryEndpoint, reviewQuery } from "@/features/project-files/api";
import { ErrorNotice, useRequestKey } from "@/shared/components";
import { privateContentOptions } from "@/shared/private-content";
import { workApi, workKeys } from "./api";
import { maxAgentFiles, taskReviewPrompt } from "./review-agent-check.model";
import { useExcerptChecks } from "./review-security-scan";
import "./review-agent-check.css";

type Props = {
  project: string;
  work: string;
  attempt: string;
  version: string;
  paths: string[];
  onBusyChange: (busy: boolean) => void;
};

export function useAgentReview(
  project: string,
  work: string,
  attempt: string,
  version: string,
) {
  const session = useUserSession();
  const identity =
    session.status === "authenticated" ? session.user.id : session.status;
  // The reviewer can leave to try the app while the agent works. Keep only
  // the task metadata in this session's cache, never its prompt or answer.
  const reviewKey = [
    "project",
    project,
    "agent-check",
    identity,
    work,
    attempt,
    version,
  ];
  const { data: review } = useQuery<Awaited<ReturnType<typeof workApi.begin>>>({
    queryKey: reviewKey,
    queryFn: skipToken,
    gcTime: Infinity,
  });
  return { review, reviewKey };
}

export function ReviewAgentCheck({
  project,
  work,
  attempt,
  version,
  paths,
  onBusyChange,
}: Props) {
  const client = useQueryClient();
  const { review, reviewKey } = useAgentReview(project, work, attempt, version);
  const [again, setAgain] = useState(false);
  const [question, setQuestion] = useState("");
  const [selection, setSelection] = useState<string[]>([]);
  const selected = selection.filter((path) => paths.includes(path));
  const key = useRequestKey();
  const start = useMutation({
    ...privateContentOptions,
    mutationFn: (instruction: string) => {
      const payload = {
        project_id: project,
        kind: "research" as const,
        instruction,
      };
      return workApi.begin(payload, key(payload));
    },
    onSuccess: (result) => {
      client.setQueryData(reviewKey, result);
      setAgain(false);
      setQuestion("");
      setSelection([]);
      void client.invalidateQueries({ queryKey: workKeys.list(project) });
    },
    onSettled: () => onBusyChange(false),
  });

  const showResult = !again && !!review;
  const requested = showResult ? [] : selected;
  const checks = useExcerptChecks(
    project,
    requested.map((path) => ({ work, attempt, version, path })),
  );
  const results = useQueries({
    queries: requested.map((path) => ({
      ...reviewQuery(repositoryEndpoint(project, work), path, version),
      refetchOnMount: "always" as const,
      refetchOnWindowFocus: false,
    })),
  });
  if (review && showResult)
    return (
      <div className="review-agent-check">
        <AgentReviewResult review={review.item} dispatchError={review.error} />
        {paths.length > 0 && (
          <Button
            className="justify-self-start"
            size="sm"
            variant="outline"
            onClick={() => setAgain(true)}
          >
            Review other files
          </Button>
        )}
      </div>
    );

  if (!paths.length)
    return <p role="status">No suggested files remain in this revision.</p>;

  const pending =
    checks.pending ||
    results.some((result) => result.isPending || result.isFetching);
  const patches = results.flatMap((result, i) => {
    const patch = matchingTaskPatch(
      { work_id: work, path: selected[i] },
      version,
      result.data,
    );
    return result.isSuccess && patch ? [patch] : [];
  });
  const unavailable = selected.filter(
    (path) => !patches.some((patch) => patch.path === path),
  );
  const instruction =
    !pending && !unavailable.length && !checks.withheld.length
      ? taskReviewPrompt(patches, question)
      : "";
  const tooLong = new TextEncoder().encode(instruction).length > 61000;
  const busy = start.isPending;
  return (
    <div className="review-agent-check">
      <p>
        A separate research task uses the diffs you select to suggest where to
        look and what to test in the app.
      </p>
      <fieldset className="min-w-0">
        <legend className="mb-2 font-medium">
          Select up to {maxAgentFiles} text diffs
        </legend>
        <div className="divide-y border-y">
          {paths.map((path) => {
            const checked = selected.includes(path);
            return (
              <label
                key={path}
                className="flex min-h-10 cursor-pointer items-center gap-3 py-2 font-mono text-xs has-disabled:cursor-default has-disabled:text-muted-foreground"
              >
                <Checkbox
                  aria-label={"Include " + path}
                  checked={checked}
                  disabled={
                    busy || (!checked && selected.length >= maxAgentFiles)
                  }
                  onCheckedChange={(value) =>
                    setSelection(
                      value === true
                        ? [...selected, path]
                        : selected.filter((item) => item !== path),
                    )
                  }
                />
                {path}
              </label>
            );
          })}
        </div>
      </fieldset>
      <label className="grid min-w-0 gap-2 font-medium">
        Question for the agent
        <Textarea
          aria-label="Question for the agent"
          placeholder="Optional, e.g. What could break on mobile?"
          maxLength={600}
          value={question}
          className="font-normal"
          disabled={busy}
          onChange={(event) => setQuestion(event.target.value)}
        />
      </label>
      {pending ? (
        <p role="status">Checking selected revisions…</p>
      ) : unavailable.length > 0 ? (
        <p role="alert">
          No matching text diff for {unavailable.join(", ")}. Deselect these
          files or refresh the review.
        </p>
      ) : checks.withheld.length ? (
        <p role="alert">
          {checks.withheld.join(" ")} Deselect these files or rescan in Security
          before sharing excerpts.
        </p>
      ) : tooLong ? (
        <p role="alert">Choose fewer files or shorten your question.</p>
      ) : (
        instruction && (
          <details>
            <summary className="cursor-pointer font-medium">
              Preview what the agent will receive
            </summary>
            <pre tabIndex={0}>{instruction}</pre>
          </details>
        )
      )}
      {start.isError && <ErrorNotice error={start.error} />}
      <div className="flex flex-wrap justify-end gap-2">
        {again && (
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() => setAgain(false)}
          >
            Previous review
          </Button>
        )}
        <Button
          disabled={!instruction || tooLong || busy}
          onClick={() => {
            onBusyChange(true);
            start.mutate(instruction);
          }}
        >
          {busy ? "Starting review…" : "Start agent review"}
        </Button>
      </div>
    </div>
  );
}
