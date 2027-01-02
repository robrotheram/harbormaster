import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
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
  const root = previous.find((rule) => rule.repo === "" && rule.path === ".");
  const paths = previous.filter((rule) => rule !== root);
  const current = root?.priority ?? 0;
  const [draft, setDraft] = useState<number>();
  const value = draft ?? current;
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
      setDraft(undefined);
    },
    onSettled: () => client.invalidateQueries({ queryKey: keys.projects }),
  });
  return (
    <section className="settings-panel" aria-labelledby="review-priorities">
      <h3 id="review-priorities" className="settings-panel-title">
        Review priorities
      </h3>
      <form
        className="project-name-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (save.isPending || value === current) return;
          save.mutate(
            value
              ? [...paths, { repo: "", path: ".", priority: value }]
              : paths,
          );
        }}
      >
        <label>
          Minimum rating
          <NativeSelect
            aria-describedby="review-rating-help"
            value={value}
            onChange={(e) => {
              setDraft(Number(e.target.value));
              save.reset();
            }}
            disabled={save.isPending}
          >
            <option value={0}>Automatic</option>
            {[3, 4, 5].map((n) => (
              <option value={n} key={n}>
                {n}/5
              </option>
            ))}
          </NativeSelect>
        </label>
        <Button size="lg" disabled={save.isPending || value === current}>
          {save.isPending ? "Saving…" : "Save rating"}
        </Button>
        <p id="review-rating-help" className="form-note">
          Applies to Suggested files across the whole project, including all
          repositories.
        </p>
        {save.isSuccess && <p role="status">Review priorities saved.</p>}
        {save.error && <ErrorNotice error={save.error} />}
      </form>
      {!!paths.length && (
        <div className="border-t pt-3">
          <h4 className="font-medium">Existing path priorities</h4>
          <ul className="divide-y text-sm">
            {paths.map((rule) => {
              const path = rule.repo ? rule.repo + "/" + rule.path : rule.path;
              return (
                <li
                  key={JSON.stringify([rule.repo, rule.path])}
                  className="flex items-center gap-2 py-1.5"
                >
                  <code className="min-w-0 flex-1 wrap-anywhere">{path}</code>
                  <span className="tabular-nums">{rule.priority}/5</span>
                  <TooltipButton
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Remove priority for ${path}`}
                    disabled={save.isPending || value !== current}
                    onClick={() =>
                      save.mutate(previous.filter((other) => other !== rule))
                    }
                  >
                    <Trash2 />
                  </TooltipButton>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
}
