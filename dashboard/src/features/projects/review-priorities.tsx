import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { ErrorNotice } from "@/shared/components";
import { TooltipButton } from "@/shared/tooltip-button";
import { request } from "@/shared/http";
import { keys } from "@/shared/query-keys";
import type { Project } from "@/shared/types";

type Rules = NonNullable<Project["review_priorities"]>;

export function ReviewPriorities({ project }: { project: Project }) {
  const client = useQueryClient();
  const previous = project.review_priorities ?? [];
  const repos = project.repositories?.map((r) => r.name) ?? [];
  if (repos.length !== 1) repos.unshift("");
  const [repo, setRepo] = useState(repos[0]);
  const [path, setPath] = useState("");
  const [priority, setPriority] = useState(3);
  const current = previous.findIndex(
    (rule) =>
      rule.repo === repo &&
      rule.path.replace(/\/$/, "") === path.trim().replace(/\/$/, ""),
  );
  const save = useMutation({
    mutationFn: (rules: Rules) =>
      request<Project>(
        `/projects/${encodeURIComponent(project.id)}/review-priorities`,
        { rules, previous },
      ),
    onSuccess: async (updated) => {
      await client.cancelQueries({ queryKey: keys.projects });
      client.setQueryData<Project[]>(keys.projects, (items) =>
        items?.map((p) =>
          p.id === updated.id
            ? { ...p, review_priorities: updated.review_priorities }
            : p,
        ),
      );
    },
    onSettled: () => client.invalidateQueries({ queryKey: keys.projects }),
  });
  const full = previous.length >= 32 && current === -1;
  return (
    <section className="settings-panel" aria-labelledby="review-priorities">
      <div>
        <h3 id="review-priorities" className="settings-panel-title">
          Review priorities
        </h3>
        <p className="text-sm text-muted-foreground">
          Set a minimum rating in Suggested. Enter an exact file path or end a
          directory with a slash. Approval rules stay the same.
        </p>
      </div>
      {!!previous.length && (
        <ul className="divide-y text-sm">
          {previous.map((rule, index) => (
            <li
              key={JSON.stringify([rule.repo, rule.path])}
              className="flex items-center gap-2 py-1.5"
            >
              <code className="min-w-0 flex-1 wrap-anywhere">
                {repos.length > 1 && (rule.repo || "Project root") + " / "}
                {rule.path}
              </code>
              <span className="tabular-nums">{rule.priority}/5</span>
              <TooltipButton
                variant="ghost"
                size="icon-sm"
                aria-label={`Remove priority for ${rule.repo ? rule.repo + "/" : ""}${rule.path}`}
                disabled={save.isPending}
                onClick={() =>
                  save.mutate(previous.filter((_, i) => i !== index))
                }
              >
                <Trash2 />
              </TooltipButton>
            </li>
          ))}
        </ul>
      )}
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!path.trim() || full || save.isPending) return;
          const rule = { repo, path: path.trim(), priority };
          const next = [...previous];
          if (current < 0) next.push(rule);
          else next[current] = rule;
          save.mutate(next, { onSuccess: () => setPath("") });
        }}
      >
        {repos.length > 1 && (
          <label>
            Repository
            <NativeSelect
              value={repo}
              disabled={save.isPending}
              onChange={(e) => setRepo(e.target.value)}
            >
              {repos.map((name) => (
                <option value={name} key={name}>
                  {name || "Project root"}
                </option>
              ))}
            </NativeSelect>
          </label>
        )}
        <label className="min-w-0 flex-1 basis-48">
          File or directory
          <Input
            value={path}
            onChange={(e) => setPath(e.target.value)}
            placeholder="src/payments/"
            maxLength={512}
            required
            disabled={save.isPending}
          />
        </label>
        <label>
          Minimum rating
          <NativeSelect
            value={priority}
            onChange={(e) => setPriority(Number(e.target.value))}
            disabled={save.isPending}
          >
            {[3, 4, 5].map((n) => (
              <option value={n} key={n}>
                {n}/5
              </option>
            ))}
          </NativeSelect>
        </label>
        <Button disabled={save.isPending || !path.trim() || full}>
          {current < 0 ? "Add priority" : "Update priority"}
        </Button>
      </form>
      {full && (
        <p role="status">
          Remove a priority before adding another. The limit is 32.
        </p>
      )}
      {save.error && <ErrorNotice error={save.error} />}
    </section>
  );
}
