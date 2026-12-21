import { usePersonalWork } from "@/features/work/personal-work";
import { Fragment, useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import {
  ChevronDown,
  ChevronRight,
  GitMerge,
  Search,
  TriangleAlert,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableHeader } from "@/components/ui/table";
import { Input } from "@/components/ui/input";
import { date } from "@/shared/format";
import type { Project } from "@/shared/types";
import type { BoardCard } from "./board-api";
import type { Feature } from "./feature-api";
import {
  featureClosed,
  featureStatus,
  requestedAt,
  linkedTasks,
  needsTester,
  nextAction,
  overlaps,
  reviewAction,
  reviewActivity,
  reviewRoute,
  serviceState,
  updatedAgo,
} from "./feature-queue";
import { WorkTitle, taskReference } from "./task-controls";
import "./feature-board.css";

const scopeLabels = {
  open: "Open",
  mine: "Needs me",
  watching: "Watching",
  unclaimed: "Unclaimed",
  closed: "Finished",
};
type Scope = keyof typeof scopeLabels;
export type FeatureFilters = { scope: Scope; search: string; expanded: string };

export function FeatureBoard({
  features,
  cards,
  memberLabel,
  me,
  myEmail,
  project,
  openFeature,
  openTask,
}: {
  features: Feature[];
  cards: ReadonlyMap<string, BoardCard>;
  memberLabel: (id: string) => string | undefined;
  me?: string;
  myEmail?: string;
  project: Project;
  openFeature: (id: string) => void;
  openTask: (id: string) => void;
}) {
  const { featureFilters } = usePersonalWork();
  const [scope, setScope] = useState<Scope>(
    featureFilters.current?.scope ?? "open",
  );
  const [search, setSearch] = useState(featureFilters.current?.search ?? "");
  const [expanded, setExpanded] = useState(
    featureFilters.current?.expanded ?? "",
  );
  const [overlap, setOverlap] = useState<{ id: string; service: string }>();
  useEffect(() => {
    featureFilters.current = { scope, search, expanded };
  }, [scope, search, expanded, featureFilters]);
  const member = (id?: string) =>
    id ? memberLabel(id) || "Project member" : "Local operator";
  const { services, contracts } = overlaps(features);
  const names = [
    ...new Set([
      ...(project.repositories || []).map((repo) => repo.name),
      ...features.flatMap((f) => [
        ...(f.services || []),
        ...(f.test_services || []),
        ...(f.changed_services || []),
      ]),
    ]),
  ];
  const rows = features.map((feature) => {
    const ids = feature.work_ids || [];
    const tasks = linkedTasks(feature, cards);
    const action = nextAction(feature, tasks, me);
    const closed = featureClosed(feature);
    const mine = !closed && !!me && action.actor === me;
    const watching =
      !!me &&
      !closed &&
      !mine &&
      (feature.owner === me ||
        feature.reviewer === me ||
        tasks.some(
          (t) =>
            t.owner_id === me ||
            t.work.controller_id === me ||
            t.work.reviewer_id === me,
        ));
    const scopes: Record<Scope, boolean> = {
      open: !closed,
      closed,
      mine,
      watching,
      unclaimed:
        !closed &&
        (needsTester(feature, tasks) ||
          tasks.some(
            (t) =>
              !t.owner_id &&
              !t.owner &&
              !t.work.controller_id &&
              !t.work.latest_attempt_id,
          )),
    };
    const people = new Set([
      feature.owner,
      feature.reviewer,
      action.actor,
      ...tasks.flatMap((t) => [
        t.owner_id,
        t.work.controller_id,
        t.work.reviewer_id,
      ]),
    ]);
    const text = [
      feature.title,
      feature.example,
      ...Array.from(people, (id) =>
        id && id === me ? `You ${myEmail || ""}` : id ? member(id) : "",
      ),
      ...tasks.map((t) => t.owner),
      ...(feature.contracts || []),
      ...(feature.services || []),
      ...(feature.test_services || []),
      ...(feature.changed_services || []),
      ...tasks.map((t) => taskReference(t) + " " + t.title),
    ]
      .join(" ")
      .toLowerCase();
    const requested =
      scope === "mine" ? requestedAt(feature, tasks) : undefined;
    const updated =
      requested ||
      tasks.reduce(
        (latest, { work }) =>
          Date.parse(work.updated_at) > Date.parse(latest)
            ? work.updated_at
            : latest,
        feature.updated_at,
      );
    return {
      feature,
      ids,
      tasks,
      action,
      closed,
      scopes,
      text,
      updated,
      requested,
    };
  });
  const visible = rows.filter(
    (row) =>
      row.scopes[scope] && row.text.includes(search.trim().toLowerCase()),
  );
  if (scope === "mine")
    visible.sort((a, b) => Date.parse(a.updated) - Date.parse(b.updated));
  const sharedContracts = [...contracts].filter(
    ([, items]) =>
      items.length > 1 &&
      visible.some(({ feature }) => items.includes(feature)),
  );
  const scopes = (Object.keys(scopeLabels) as Scope[]).filter(
    (k) => me || (k !== "mine" && k !== "watching"),
  );
  return (
    <section className="feature-board" aria-label="Project features">
      <div className="overview-scope-bar">
        <nav className="team-scopes" aria-label="Feature scope">
          {scopes.map((key) => (
            <Button
              key={key}
              variant="ghost"
              aria-pressed={scope === key}
              onClick={() => setScope(key)}
            >
              {scopeLabels[key]}{" "}
              <span className="scope-count">
                {rows.filter((r) => r.scopes[key]).length}
              </span>
            </Button>
          ))}
        </nav>
        <div className="board-search">
          <Search size={16} />
          <Input
            aria-label="Find features"
            type="search"
            className="h-8 shadow-none"
            placeholder="Feature, service, contract or person…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      </div>
      {sharedContracts.length > 0 && (
        <details className="contract-overlap">
          <summary>
            <GitMerge size={16} aria-hidden />
            {sharedContracts.length} shared{" "}
            {sharedContracts.length === 1 ? "contract" : "contracts"}
            <ChevronDown size={14} aria-hidden />
          </summary>
          <div>
            {sharedContracts.map(([name, affected]) => (
              <p key={name}>
                <code>{name}</code>{" "}
                {affected.map((f, i) => (
                  <Fragment key={f.id}>
                    {i > 0 && ", "}
                    <Button
                      variant="link"
                      className="h-auto min-w-0 max-w-full whitespace-normal p-0 text-inherit"
                      aria-label={`View ${name} in ${f.title}`}
                      onClick={() => openFeature(f.id)}
                    >
                      {f.title} · {member(f.owner)}
                    </Button>
                  </Fragment>
                ))}
              </p>
            ))}
          </div>
        </details>
      )}
      {!visible.length ? (
        <div className="overview-empty">
          <h2>
            {search
              ? "No features match your search"
              : scope === "mine"
                ? "No decisions waiting for you"
                : "No features in this view"}
          </h2>
          <Button
            variant="outline"
            onClick={() => {
              setScope(scope === "open" && !search ? "closed" : "open");
              setSearch("");
            }}
          >
            {scope === "open" && !search
              ? "Show finished features"
              : "Show open features"}
          </Button>
        </div>
      ) : (
        <Table
          containerProps={{ className: "dashboard-panel" }}
          className="service-map"
          aria-label="Service changes and next actions"
          data-many={names.length > 5}
        >
          <TableHeader>
            <tr>
              <th scope="col">Feature and owner</th>
              {names.map((name) => (
                <th scope="col" key={name}>
                  {name}
                </th>
              ))}
              <th scope="col">Next action</th>
            </tr>
          </TableHeader>
          <TableBody>
            {visible.map(
              ({
                feature: f,
                ids,
                tasks,
                action,
                closed,
                updated,
                requested,
              }) => {
                const shown = expanded === f.id;
                const service =
                  overlap?.id === f.id ? overlap.service : undefined;
                const others = service
                  ? services.get(service)?.filter((o) => o.id !== f.id)
                  : undefined;
                return (
                  <Fragment key={f.id}>
                    <tr
                      className="feature-row"
                      onClick={(event) => {
                        if (
                          !(event.target as Element).closest("a,button") &&
                          !window.getSelection()?.toString()
                        )
                          openFeature(f.id);
                      }}
                    >
                      <td className="feature-identity">
                        <WorkTitle onClick={() => openFeature(f.id)}>
                          {f.title}
                        </WorkTitle>
                        <div>
                          <span>{member(f.owner)}</span>
                          <span
                            className={f.freshness ? "feature-risk" : undefined}
                          >
                            {featureStatus(f, tasks)}
                          </span>
                          {f.risk === "critical" && (
                            <span className="feature-risk">Critical</span>
                          )}
                          {ids.length > 0 && (
                            <Button
                              variant="link"
                              size="xs"
                              className="px-0 text-inherit"
                              aria-expanded={shown}
                              aria-label={`${ids.length} ${ids.length === 1 ? "task" : "tasks"} for ${f.title}`}
                              onClick={() => setExpanded(shown ? "" : f.id)}
                            >
                              {shown ? <ChevronDown /> : <ChevronRight />}
                              {ids.length} {ids.length === 1 ? "task" : "tasks"}
                            </Button>
                          )}
                        </div>
                      </td>
                      {names.map((name) => {
                        const state = serviceState(f, name);
                        const affected = services.get(name) || [];
                        const shared =
                          affected.length > 1 && affected.includes(f);
                        return (
                          <td
                            key={name}
                            className="feature-map-service"
                            data-service={name}
                          >
                            {shared ? (
                              <Button
                                variant="ghost"
                                className="h-auto whitespace-normal"
                                type="button"
                                data-change={state}
                                data-overlap="true"
                                aria-expanded={service === name}
                                aria-label={`${state} · ${name} · ${affected.length - 1} other ${affected.length === 2 ? "edit" : "edits"} alongside ${f.title}`}
                                onClick={() =>
                                  setOverlap(
                                    service === name
                                      ? undefined
                                      : { id: f.id, service: name },
                                  )
                                }
                              >
                                <TriangleAlert size={12} aria-hidden />
                                {state}
                              </Button>
                            ) : (
                              <span data-change={state}>{state || "·"}</span>
                            )}
                          </td>
                        );
                      })}
                      <td className="feature-next">
                        <Button
                          variant="link"
                          className="h-auto justify-start whitespace-normal p-0 text-inherit"
                          aria-haspopup="dialog"
                          onClick={() => openFeature(f.id)}
                        >
                          {action.label} <ChevronRight size={14} aria-hidden />
                        </Button>
                        <div>
                          {!closed &&
                            (action.actor || f.stage !== "building") && (
                              <span>{member(action.actor)}</span>
                            )}
                          <time
                            dateTime={updated}
                            title={
                              (requested ? "Requested " : "Updated ") +
                              date(updated)
                            }
                          >
                            {updatedAgo(updated)}
                          </time>
                        </div>
                      </td>
                    </tr>
                    {service && !!others?.length && (
                      <tr className="feature-task-list">
                        <td colSpan={names.length + 2}>
                          <strong>Other edits in {service}</strong>
                          {others.map((other) => (
                            <div key={other.id}>
                              <WorkTitle onClick={() => openFeature(other.id)}>
                                {other.title}
                              </WorkTitle>
                              <span>{member(other.owner)}</span>
                            </div>
                          ))}
                        </td>
                      </tr>
                    )}
                    {shown && (
                      <tr className="feature-task-list">
                        <td colSpan={names.length + 2}>
                          {tasks.length !== ids.length && (
                            <p>Some linked tasks could not be loaded.</p>
                          )}
                          {tasks.map((task) => (
                            <div key={task.id}>
                              <WorkTitle onClick={() => openTask(task.id)}>
                                {taskReference(task)} {task.title}
                              </WorkTitle>
                              <span>{reviewActivity(task, f)}</span>
                              {task.work.latest_attempt_id && (
                                <Link
                                  className="task-inline-action"
                                  to="/projects/$projectId/$section"
                                  params={{
                                    projectId: project.id,
                                    section: "work",
                                  }}
                                  search={reviewRoute(task)}
                                >
                                  {reviewAction(task, me, f)}
                                </Link>
                              )}
                            </div>
                          ))}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              },
            )}
          </TableBody>
        </Table>
      )}
      {!!names.length && !!visible.length && (
        <details className="service-key">
          <summary>
            Service key <ChevronDown size={14} aria-hidden />
          </summary>
          <div className="feature-key">
            <span>
              <TriangleAlert size={13} aria-hidden /> Concurrent edits
            </span>
            <span>Edit · Planned change</span>
            <span>Changed · Last candidate</span>
            <span>Test · Compatibility check</span>
            <span>Unplanned · Outside scope</span>
          </div>
        </details>
      )}
    </section>
  );
}
