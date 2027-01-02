import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { GitBranch } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { ErrorNotice } from "@/shared/components";
import type { Project } from "@/shared/types";
import { repositoryOptions } from "../project-files/git-browser";
import type { Feature, ReviewLink } from "./feature-api";

type Props = {
  feature: Feature;
  project: Project;
  admin: boolean;
  canEdit: boolean;
  busy: boolean;
  send: (change: {
    action: string;
    revision: number;
    targets: Record<string, string>;
    reviews: Record<string, ReviewLink>;
  }) => void;
};

type Destination = {
  name: string;
  branch: string;
  connection: string;
  number: string;
};

function needsConfirmation(f: Feature) {
  return (
    (f.review_policy === "provider" || f.review_policy === "require_ci") &&
    !!Object.keys(f.reviews ?? {}).length &&
    !f.review_links_confirmed
  );
}

function ReviewEditor({
  feature: f,
  project,
  admin,
  busy,
  send,
  close,
}: Props & { close: () => void }) {
  const connections = useQuery(repositoryOptions(project.id));
  const [initial] = useState(() => {
    const names = project.repositories?.map((r) => r.name) ?? [];
    if (names.length !== 1) names.unshift("");
    return {
      revision: f.revision,
      rows: names.map((name) => ({
        name,
        branch: f.targets?.[name] ?? "",
        connection: f.reviews?.[name]?.connection_id ?? "",
        number: String(f.reviews?.[name]?.number ?? ""),
      })),
    };
  });
  const [rows, set] = useState(initial.rows);
  const changed = rows.some(
    (r, i) => r.branch.trim() !== initial.rows[i].branch,
  );
  const stale = initial.revision !== f.revision;
  function edit(name: string, fields: Partial<Destination>) {
    set((old) => old.map((r) => (r.name === name ? { ...r, ...fields } : r)));
  }
  return (
    <form
      className="feature-edit"
      onSubmit={(e) => {
        e.preventDefault();
        if (stale || busy) return;
        send({
          action: "review_settings",
          revision: initial.revision,
          targets: Object.fromEntries(
            rows
              .filter((r) => r.branch.trim())
              .map((r) => [r.name, r.branch.trim()]),
          ),
          reviews: Object.fromEntries(
            rows
              .filter((r) => r.connection)
              .map((r) => [
                r.name,
                { connection_id: r.connection, number: Number(r.number) },
              ]),
          ),
        });
      }}
    >
      <fieldset disabled={busy}>
        {admin && (
          <p className="feature-hint">
            Use an existing local branch. Leave it blank to follow the shared
            checkout. A new task starts from that branch. Existing task branches
            keep their history.
          </p>
        )}
        {connections.error && <ErrorNotice error={connections.error} />}
        {connections.isSuccess && !connections.data.items?.length && (
          <p className="feature-hint">
            An operator can enable a GitHub or GitLab repository for this
            project to link a review.
          </p>
        )}
        {rows.map(({ name, branch, connection, number }) => {
          const label = name || "Project root";
          const choices = connections.data?.items ?? [];
          return (
            <div className="grid min-w-0 gap-2" key={name}>
              <strong>{label}</strong>
              <div className="feature-fields">
                {admin && (
                  <label>
                    Target branch
                    <Input
                      aria-label={"Target branch for " + label}
                      value={branch}
                      maxLength={200}
                      placeholder={
                        f.snapshot?.repositories.find((r) => r.name === name)
                          ?.branch || "Current branch"
                      }
                      onChange={(e) => edit(name, { branch: e.target.value })}
                    />
                  </label>
                )}
                {(!!choices.length || connection) && (
                  <label>
                    Repository connection
                    <NativeSelect
                      aria-label={"Review repository for " + label}
                      value={connection}
                      onChange={(e) =>
                        edit(name, { connection: e.target.value, number: "" })
                      }
                    >
                      <option value="">No linked review</option>
                      {connection &&
                        !choices.some((c) => c.id === connection) && (
                          <option value={connection}>
                            Connection unavailable
                          </option>
                        )}
                      {choices.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.host} · {c.repository}
                        </option>
                      ))}
                    </NativeSelect>
                  </label>
                )}
                {connection && (
                  <label>
                    PR or MR number
                    <Input
                      aria-label={"Review number for " + label}
                      type="number"
                      required
                      min={1}
                      max={2147483647}
                      value={number}
                      onChange={(e) => edit(name, { number: e.target.value })}
                    />
                  </label>
                )}
              </div>
            </div>
          );
        })}
        {changed && (
          <p className="feature-alert">
            Check the updated comparison for commits inherited from the original
            branch. Remote requests keep their current targets.
          </p>
        )}
        {stale && (
          <p className="feature-alert">
            The feature changed. Reopen the settings to see the latest targets.
          </p>
        )}
        <div className="feature-actions">
          <Button
            disabled={
              stale ||
              (rows === initial.rows && !(admin && needsConfirmation(f)))
            }
            type="submit"
          >
            {changed
              ? "Change targets"
              : admin && needsConfirmation(f)
                ? "Confirm review links"
                : "Save review links"}
          </Button>
          <Button type="button" variant="ghost" onClick={close}>
            Cancel
          </Button>
        </div>
      </fieldset>
    </form>
  );
}

export function ReviewSettings(props: Props) {
  const { feature: f, admin, canEdit } = props;
  const [editing, toggle] = useState(false);
  const provider = f.review_policy === "provider";
  const requireCI = f.review_policy === "require_ci";
  const editable =
    canEdit && (admin || !requireCI || !f.review_links_confirmed);
  const targets = Object.entries(f.targets ?? {});
  if (!canEdit && !targets.length && !provider && !requireCI) return null;
  return (
    <section className="feature-section" aria-label="Integration">
      <div className="feature-actions">
        <h3>
          {provider
            ? "Review and merge on GitHub or GitLab"
            : "Local integration"}
        </h3>
        {editable && !editing && (
          <Button variant="outline" size="sm" onClick={() => toggle(true)}>
            <GitBranch />
            {admin ? "CI & targets" : "Link review"}
          </Button>
        )}
      </div>
      {provider && (
        <p className="feature-hint">
          The repository controls approval, required checks and merging.
        </p>
      )}
      {requireCI && (
        <p className="feature-hint">
          Linked changes need passing CI builds before local approval and
          integration.
        </p>
      )}
      {canEdit && needsConfirmation(f) && (
        <p className="feature-alert">
          A project administrator must confirm the linked repositories and
          requests in CI &amp; targets before they count toward integration.
        </p>
      )}
      {!editing &&
        targets.map(([name, branch]) => (
          <div key={name} className="feature-service">
            <span>{name || "Project root"}</span>
            <code>{branch}</code>
          </div>
        ))}
      {editing && editable && (
        <ReviewEditor {...props} close={() => toggle(false)} />
      )}
    </section>
  );
}
