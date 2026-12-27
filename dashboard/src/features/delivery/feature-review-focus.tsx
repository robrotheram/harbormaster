import { useState } from "react";
import { Link } from "@tanstack/react-router";
import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Bot, ChevronRight, ArrowUpRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { FileCode } from "@/features/file-viewer/file-code";
import { repositoryEndpoint, reviewQuery } from "@/features/project-files/api";
import { workApi, workKeys } from "@/features/work/api";
import { reviewLocation } from "@/features/work/review-context";
import { useDiscussion } from "@/features/work/review-discussion";
import { useExcerptChecks } from "@/features/work/review-security-scan";
import { ErrorNotice, useRequestKey } from "@/shared/components";
import { privateContentOptions } from "@/shared/private-content";
import { AgentReviewResult } from "./agent-review";
import type { BoardCard } from "./board-api";
import type { Feature } from "./feature-api";
import {
  fileKey,
  matchingPatch,
  reviewOrder,
  reviewPrompt,
  type ReviewFile,
} from "./feature-review-focus.model";
import "./feature-review-focus.css";

type Props = { feature: Feature; tasks: BoardCard[] };
type File = ReviewFile & { version: string };
const limit = 3;

function patchOptions(project: string, file: File) {
  return {
    ...reviewQuery(
      repositoryEndpoint(project, file.work_id),
      file.path,
      file.version,
    ),
    ...privateContentOptions,
    staleTime: Infinity,
    enabled: !!file.version,
  };
}

function TaskLink({ task }: { task: BoardCard }) {
  return (
    <Link
      to="/projects/$projectId/$section"
      params={{ projectId: task.project_id, section: "work" }}
      search={{ work: task.id, view: "review" }}
    >
      Full review · {task.number ? "#" + task.number : task.title || task.id}{" "}
      <ArrowUpRight />
    </Link>
  );
}

function Blockers({ task }: { task: BoardCard }) {
  const { query, threads } = useDiscussion(task.work);
  const open = threads.filter((t) => t.blocking && !t.resolved_by);
  if (!query.isError && !open.length) return null;
  return (
    <div className="feature-alert">
      {query.isError ? (
        <p>Could not check for open blockers.</p>
      ) : (
        <>
          <strong>
            {open.length === 1
              ? "1 open blocker"
              : open.length + " open blockers"}
          </strong>
          {open.map((t) => (
            <details key={t.id}>
              <summary>
                {t.attempt !== task.work.latest_attempt_id &&
                  "Earlier revision · "}
                {t.path ? reviewLocation(t.path, t.line) : "Task discussion"}
              </summary>
              <p>{t.messages[0].text}</p>
            </details>
          ))}
        </>
      )}
      <TaskLink task={task} />
    </div>
  );
}

function Patch({ project, file }: { project: string; file: File }) {
  const query = useQuery(patchOptions(project, file));
  const patch = matchingPatch(file, file.version, query.data);
  if (query.isError) return <ErrorNotice error={query.error} />;
  if (query.isPending) return <p role="status">Loading task diff…</p>;
  if (!patch)
    return (
      <p className="feature-hint">
        No matching text diff. Check the current task review.
      </p>
    );
  return (
    <div className="feature-focus-patch">
      {patch.truncated && (
        <p role="status">Showing the beginning of this patch.</p>
      )}
      <FileCode
        patch
        path={file.path}
        content={patch.patch}
        diffStyle="unified"
        wrapLines
      />
    </div>
  );
}

function AgentRequest({
  feature,
  files,
  busy,
  start,
}: {
  feature: Feature;
  files: File[];
  busy: boolean;
  start: (instruction: string) => void;
}) {
  const [question, setQuestion] = useState("");
  const checks = useExcerptChecks(
    feature.project_id,
    files.map((file) => ({
      work: file.work_id,
      attempt: feature.snapshot!.attempts[file.work_id],
      version: file.version,
      path: file.path,
    })),
  );
  const results = useQueries({
    queries: files.map((f) => patchOptions(feature.project_id, f)),
  });
  const patches = files.map((file, i) =>
    matchingPatch(file, file.version, results[i].data),
  );
  const missing = files.filter((_, i) => results[i].isError || !patches[i]);
  const loading = checks.pending || results.some((r) => r.isPending);
  const instruction =
    !loading && !checks.withheld.length && !missing.length && files.length
      ? reviewPrompt(
          feature,
          patches.flatMap((p) => (p ? [p] : [])),
          question,
        )
      : "";
  const tooLong = new TextEncoder().encode(instruction).length > 61000;
  return (
    <div className="feature-focus-agent">
      <Textarea
        aria-label="Question for the agent"
        placeholder="Optional question about the change"
        maxLength={600}
        value={question}
        disabled={busy}
        onChange={(e) => setQuestion(e.target.value)}
      />
      {!files.length ? (
        <p role="status">Select a patch to review.</p>
      ) : loading ? (
        <p role="status">Checking selected revisions…</p>
      ) : missing.length > 0 ? (
        <p role="alert">
          No matching text diff for {missing.map((f) => f.path).join(", ")}.
          Deselect unavailable files or check the full task review.
        </p>
      ) : checks.withheld.length ? (
        <p role="alert">
          {checks.withheld.join(" ")} Deselect these files or rescan in the full
          task review before sharing excerpts.
        </p>
      ) : tooLong ? (
        <p role="alert">Choose fewer files or shorten your question.</p>
      ) : (
        instruction && (
          <details>
            <summary>Preview what the agent will receive</summary>
            <pre tabIndex={0}>{instruction}</pre>
          </details>
        )
      )}
      <div className="feature-actions">
        <Button
          disabled={busy || !instruction || tooLong || loading}
          onClick={() => start(instruction)}
        >
          {busy ? "Starting review…" : "Start agent review"}
        </Button>
        <small>The agent advises you in a separate research task.</small>
      </div>
    </div>
  );
}

function FocusFiles({ feature: f, tasks }: Props) {
  const snapshot = f.snapshot!;
  const client = useQueryClient();
  const key = useRequestKey();
  const review = useMutation({
    ...privateContentOptions,
    mutationFn: (instruction: string) => {
      const payload = {
        project_id: f.project_id,
        kind: "research" as const,
        instruction,
      };
      return workApi.begin(payload, key(payload));
    },
    onSuccess: () =>
      client.invalidateQueries({ queryKey: workKeys.list(f.project_id) }),
  });
  const delta = snapshot.evidence?.truncated ? undefined : f.file_delta;
  const [since, setSince] = useState(true);
  const [expanded, setExpanded] = useState(false);
  const [open, setOpen] = useState("");
  const [selection, select] = useState<string[]>();
  const changed = new Set(delta?.changed.map(fileKey));
  const files = reviewOrder(f).map(({ file, ...rest }) => {
    const task = tasks.find((t) => t.id === file.work_id);
    const current =
      task?.work.latest_attempt_id === snapshot.attempts[file.work_id] &&
      task?.work.state === "awaiting_review";
    const version = current
      ? (f.current_versions ?? snapshot.versions)[file.work_id] || ""
      : "";
    return { ...rest, file: { ...file, version }, task };
  });
  const comparing = !!delta && since;
  const rows = comparing ? files.filter((row) => changed.has(row.key)) : files;
  const visible = expanded ? rows : rows.slice(0, limit);
  const selected = visible.filter(
    (row) => selection?.includes(row.key) && row.file.version,
  );
  const preparing = selection !== undefined && !review.data;
  function switchMode(value: boolean) {
    setSince(value);
    setExpanded(false);
    setOpen("");
    select(undefined);
  }
  return (
    <>
      <div className="feature-actions">
        <h3>Review focus</h3>
        {!review.data && visible.some((r) => r.file.version) && (
          <Button
            variant="outline"
            size="sm"
            disabled={review.isPending}
            aria-expanded={preparing}
            onClick={() =>
              select(
                preparing
                  ? undefined
                  : visible
                      .filter((r) => r.file.version)
                      .slice(0, limit)
                      .map((r) => r.key),
              )
            }
          >
            <Bot /> {preparing ? "Cancel agent review" : "Ask an agent"}
          </Button>
        )}
      </div>
      {tasks
        .filter((t) => t.work.state === "awaiting_review")
        .map((task) => (
          <Blockers key={task.id} task={task} />
        ))}
      {delta && (
        <div className="feature-actions">
          <div
            role="group"
            aria-label="Compare task changes"
            className="feature-modes flex-wrap"
          >
            <Button
              variant="ghost"
              size="sm"
              aria-pressed={comparing}
              disabled={review.isPending}
              onClick={() => switchMode(true)}
            >
              Since candidate {delta.previous} · {delta.changed.length}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              aria-pressed={!comparing}
              disabled={review.isPending}
              onClick={() => switchMode(false)}
            >
              All files · {files.length}
            </Button>
          </div>
        </div>
      )}
      {snapshot.evidence?.truncated ? (
        <p className="feature-hint">
          File list incomplete. Open each task review for all changes.
        </p>
      ) : !snapshot.evidence ? (
        <p className="feature-hint">
          This candidate has no saved file list. Open a task review for its
          changes.
        </p>
      ) : !delta && snapshot.number > 1 ? (
        <p className="feature-hint">
          No complete comparison is available. Showing the current task changes.
        </p>
      ) : null}
      {preparing && (
        <p className="feature-hint">
          Choose up to three patches. The agent gets excerpts, the acceptance
          example, test plan and any previous failure. Check for sensitive data
          before sending.
        </p>
      )}
      {snapshot.evidence &&
        rows.length === 0 &&
        !snapshot.evidence.truncated && (
          <p className="feature-hint">
            {comparing
              ? "No new or modified task diffs since candidate " +
                delta.previous +
                "."
              : "No file changes in these tasks."}
          </p>
        )}
      {!!visible.length && (
        <div>
          {visible.map(({ file, reason, key, task }) => (
            <div key={key} className="feature-focus-file">
              <div className="feature-actions">
                {preparing && file.version && (
                  <Checkbox
                    aria-label={
                      "Include " + file.path + " from " + file.work_id
                    }
                    checked={selection.includes(key)}
                    disabled={
                      review.isPending ||
                      (!selection.includes(key) && selected.length >= limit)
                    }
                    onCheckedChange={(checked) =>
                      select(
                        checked
                          ? [...selection, key]
                          : selection.filter((v) => v !== key),
                      )
                    }
                  />
                )}
                <Button
                  variant="ghost"
                  className="feature-focus-path"
                  aria-expanded={open === key}
                  onClick={() => setOpen(open === key ? "" : key)}
                >
                  <ChevronRight />
                  <span>{file.path}</span>
                </Button>
                {(reason || tasks.length > 1) && (
                  <small>
                    {reason}
                    {tasks.length > 1 && task?.number ? " #" + task.number : ""}
                  </small>
                )}
              </div>
              {open === key && (
                <>
                  <div className="feature-actions">
                    <small>
                      {file.version
                        ? "Task diff against its base"
                        : "This task revision is no longer available."}
                    </small>
                    {task && <TaskLink task={task} />}
                  </div>
                  {file.version && <Patch project={f.project_id} file={file} />}
                </>
              )}
            </div>
          ))}
          {rows.length > limit && (
            <Button
              variant="link"
              size="sm"
              aria-expanded={expanded}
              disabled={review.isPending}
              onClick={() => {
                setExpanded(!expanded);
                if (expanded)
                  select(
                    selection?.filter((k) =>
                      rows.slice(0, limit).some((r) => r.key === k),
                    ),
                  );
              }}
            >
              {expanded
                ? "Show fewer files"
                : "Show " +
                  (rows.length - limit) +
                  (rows.length - limit === 1 ? " more file" : " more files")}
            </Button>
          )}
        </div>
      )}
      {comparing && delta.removed.length > 0 && (
        <details>
          <summary>
            No longer in the task diffs · {delta.removed.length}
          </summary>
          {delta.removed.map((file) => (
            <p key={fileKey(file)}>{file.path}</p>
          ))}
        </details>
      )}
      {preparing && (
        <AgentRequest
          feature={f}
          files={selected.map((r) => r.file)}
          busy={review.isPending}
          start={(instruction) => review.mutate(instruction)}
        />
      )}
      {review.isError && <ErrorNotice error={review.error} />}
      {review.data && (
        <div className="feature-focus-agent">
          <strong>Agent suggestions for candidate {snapshot.number}</strong>
          <AgentReviewResult
            review={review.data.item}
            dispatchError={review.data.error}
          />
        </div>
      )}
    </>
  );
}

export function FeatureReviewFocus({ feature, tasks }: Props) {
  if (!feature.snapshot) return null;
  return (
    <section className="feature-section" aria-label="Review focus">
      <FocusFiles
        key={feature.id + ":" + feature.snapshot.number}
        feature={feature}
        tasks={tasks}
      />
    </section>
  );
}
