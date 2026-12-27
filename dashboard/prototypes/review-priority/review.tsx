import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  ArrowLeft,
  ArrowRight,
  Bike,
  Check,
  CheckCircle2,
  ChevronRight,
  CircleAlert,
  GitBranch,
  History,
  Link2,
  MessageSquare,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TooltipButton } from "@/shared/tooltip-button";
import { ActionDialog, type Action, type ActionKind } from "./actions";
import { Activity, Panel, Patch, Settings, type EventItem } from "./panels";
import {
  files,
  findings,
  suggested,
  type PathRule,
  type Revision,
  type Finding,
  type ReviewFile,
} from "./model";
import { SecurityTable } from "./security";
import "./workbench.css";

type View = "Suggested" | "All files" | "Security" | "Since review";
type Modal = "settings" | "finish" | "history" | "reset";
type Decision =
  "Awaiting review" | "Changes requested" | "Approved" | "Integrated";
type Progress = { ratings: boolean; revision: Revision; viewed: string[] };
const storageKey = "harbormaster.city-bikes-priority.demo.v1";
const initial: Progress = { ratings: true, revision: 1, viewed: [] };
function loadProgress(): Progress {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || "null");
    if (
      saved &&
      [1, 2].includes(saved.revision) &&
      Array.isArray(saved.viewed) &&
      typeof saved.ratings === "boolean"
    )
      return saved;
  } catch {
    /* Storage is optional in an embedded preview. */
  }
  return initial;
}
const failure: EventItem = {
  revision: 1,
  title: "Test feedback",
  fileId: "reserve",
  body: "Maya and Sam both reserved the last bike. Check src/reserve.ts and repeat the two requests together.",
};
const names = {
  task: "Task saved to Planned",
  instructions: "Private draft saved",
  changes: "Changes requested",
  discuss: "Comment posted",
};

function Review({ reset }: { reset: () => void }) {
  const [progress, save] = useState(loadProgress);
  const { revision, viewed, ratings } = progress;
  const [rules, setRules] = useState<PathRule[]>([]);
  const [events, setEvents] = useState<EventItem[]>([failure]);
  const [draft, setDraft] = useState("");
  const [decision, decide] = useState<Decision>("Awaiting review");
  const [action, setAction] = useState<Action>();
  const [modal, setModal] = useState<Modal>();
  const [notice, setNotice] = useState("");
  const [scanning, setScanning] = useState(false);
  const [urgentOnly, setUrgentOnly] = useState(false);
  const [focused, focus] = useState<Finding>();
  const [view, setView] = useState<View>(
    revision === 1 ? "Suggested" : "Since review",
  );
  const [active, select] = useState(revision === 1 ? "lock" : "test");
  const [origin, setOrigin] = useState<{ view: View; file: string }>();
  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(progress));
    } catch {
      /* Session-only fallback. */
    }
  }, [progress]);
  useEffect(() => {
    if (!scanning) return;
    const handle = setTimeout(() => {
      setScanning(false);
      setNotice("Sample scan complete. No further changes.");
    }, 850);
    return () => clearTimeout(handle);
  }, [scanning]);

  const current = files(revision, rules);
  const issues = findings(revision);
  const open = issues.filter((f) => f.change !== "Fixed");
  const urgent = open.filter(
    (f) =>
      f.change === "New" && (f.type === "Secret" || f.severity === "Critical"),
  );
  const blockers = events.filter((e) => e.block && !e.resolution);
  const blockedIds = blockers.flatMap((e) => (e.fileId ? [e.fileId] : []));
  const picks = suggested(current, blockedIds);
  const prior = new Set(files(1, []).map((f) => f.fingerprint));
  const changed = current.filter((f) => !prior.has(f.fingerprint));
  const lists = {
    Suggested: picks,
    "All files": current,
    "Since review": changed,
  };
  const list = view === "Security" ? [] : lists[view];
  const file = list.find((f) => f.id === active) || list[0];
  const hasSeen = (f: ReviewFile) => viewed.includes(f.fingerprint);
  const next = file
    ? [
        ...list.slice(list.indexOf(file) + 1),
        ...list.slice(0, list.indexOf(file)),
      ].find((f) => !hasSeen(f))
    : undefined;
  const related = file?.related
    ? current.find((f) => f.id === file.related)
    : undefined;
  const go = (dest: View, id?: string) => {
    setOrigin(undefined);
    setView(dest);
    focus(undefined);
    setUrgentOnly(false);
    if (dest !== "Security") select(id ?? lists[dest][0].id);
  };
  const openWarning = () => {
    setModal(undefined);
    go("Security");
    setUrgentOnly(true);
  };
  const showAction = (kind: ActionKind, rows: Finding[]) => {
    setModal(undefined);
    setAction({ kind, rows });
  };
  const add = (item: EventItem) => setEvents((prev) => [item, ...prev]);
  const submit = (text: string, block: boolean) => {
    if (!action) return;
    const { kind, rows } = action;
    const title = block ? "Blocking comment" : names[kind];
    if (kind === "instructions") setDraft(text);
    else {
      const finding = kind === "discuss" ? rows[0] : undefined;
      add({
        title,
        body: text,
        revision,
        block,
        finding: finding?.id,
        fileId:
          finding?.fileId ??
          (kind === "discuss" && !rows.length ? file?.id : undefined),
      });
    }
    if (kind === "changes") decide("Changes requested");
    setNotice(title);
    setAction(undefined);
  };
  const loadFix = () => {
    save({
      revision: 2,
      ratings,
      viewed: files(2, [])
        .filter(hasSeen)
        .map((f) => f.fingerprint),
    });
    decide("Awaiting review");
    setScanning(false);
    setModal(undefined);
    go("Since review", "test");
    add({
      revision: 2,
      title: "Proposed fix loaded",
      body: "Updated the dependencies and added a test for simultaneous requests.",
    });
    setNotice("Two files changed. The two new dependency findings are fixed.");
  };
  const record = (value: "Approved" | "Integrated") => {
    decide(value);
    setModal(undefined);
    add({
      revision,
      title: value,
      body: "Revision " + revision + " · All eight files across api and web.",
    });
    setNotice(
      value === "Approved"
        ? "Revision approved. Integration is a separate decision."
        : "Local integration simulated. No repository was changed.",
    );
  };
  const notes: Record<string, string[]> = {};
  for (const e of events) {
    if (e.finding && e.revision === revision)
      (notes[e.finding] ??= []).push(e.body);
  }
  const tableProps = {
    findings: issues,
    notes,
    visible: view === "Security",
    canRequest: decision === "Awaiting review",
    onClearUrgent: () => setUrgentOnly(false),
    onAction: showAction,
    onFile: (f: Finding) => {
      if (f.fileId) {
        setView("All files");
        select(f.fileId);
        focus(f);
      }
    },
  };
  const reviewed = current.filter(hasSeen).length;
  const warning = urgent.length > 0 && (
    <Button variant="ghost" className="warn" onClick={openWarning}>
      <ShieldAlert aria-hidden />
      <span>Trivy found {urgent.length} new Critical vulnerability</span>
      <small className="hint">View finding</small>
      <ChevronRight aria-hidden />
    </Button>
  );
  const held = blockers.length > 0;
  const integrated = decision === "Integrated";
  const fileChanges = file?.diff.split("\n") ?? [];
  const views: View[] =
    revision === 1
      ? ["Suggested", "All files", "Security"]
      : ["Suggested", "All files", "Security", "Since review"];
  return (
    <>
      <header className="spread work-top">
        <div className="crumbs">
          <Bike aria-hidden />
          <strong>City Bikes</strong>
          <span className="slash">/</span>
          <span className="task-id">Demo task #42</span>
          <span className="slash">/</span>Revision {revision}
        </div>
        <div className="tools">
          {revision === 1 && !integrated && (
            <Button size="sm" variant="outline" onClick={loadFix}>
              <GitBranch aria-hidden />
              Load proposed fix
            </Button>
          )}
          <TooltipButton
            size="icon-sm"
            variant="ghost"
            aria-label="Reset demo"
            onClick={() => setModal("reset")}
          >
            <RotateCcw aria-hidden />
          </TooltipButton>
        </div>
      </header>
      <div className="spread work-title">
        <div>
          <h1>Reserve the last bike</h1>
          <p className="subline">{decision} · 8 files · api, web</p>
        </div>
        <div className="tools">
          <TooltipButton
            size="icon"
            variant="ghost"
            aria-label="Project priorities"
            onClick={() => setModal("settings")}
          >
            <SlidersHorizontal aria-hidden />
          </TooltipButton>
          <Button size="sm" variant="ghost" onClick={() => setModal("history")}>
            <History aria-hidden />
            Activity
          </Button>
          <Button className="finish" onClick={() => setModal("finish")}>
            {decision === "Approved"
              ? "Integrate"
              : integrated
                ? "View decision"
                : "Finish review"}
          </Button>
        </div>
      </div>
      {warning}
      {held && (
        <div className="info-line error">
          <CircleAlert aria-hidden />
          <p>
            {blockers.length} open{" "}
            {blockers.length === 1 ? "blocker" : "blockers"}
          </p>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setModal("history")}
          >
            Review blockers
          </Button>
        </div>
      )}
      {notice && (
        <div className="info-line notice" role="status">
          <CheckCircle2 aria-hidden />
          <p>{notice}</p>
          <TooltipButton
            variant="ghost"
            size="icon-sm"
            aria-label="Dismiss update"
            onClick={() => setNotice("")}
          >
            <X aria-hidden />
          </TooltipButton>
        </div>
      )}
      <div className="navline">
        <nav className="tabs" aria-label="Review views">
          {views.map((label) => (
            <Button
              key={label}
              size="sm"
              variant="ghost"
              aria-pressed={view === label}
              aria-label={label}
              onClick={() => go(label)}
            >
              {label}
              <span className="num">
                {label === "Security" ? open.length : lists[label].length}
              </span>
            </Button>
          ))}
        </nav>
        <div className="nav-end">
          {view === "Security" ? (
            <>
              <span className="subdued" role="status">
                {scanning ? "Rescanning…" : "Trivy · 3 repositories"}
              </span>
              <Button
                size="sm"
                variant="ghost"
                disabled={scanning}
                onClick={() => setScanning(true)}
              >
                <RefreshCw aria-hidden />
                Rescan
              </Button>
            </>
          ) : (
            <label>
              <Checkbox
                checked={ratings}
                onCheckedChange={(v) =>
                  save({ ...progress, ratings: v === true })
                }
              />
              Show priority ratings
            </label>
          )}
        </div>
      </div>
      <div hidden={view !== "Security"} className="sec-main">
        <SecurityTable
          {...tableProps}
          key={revision}
          focusId={view === "Security" ? focused?.id : undefined}
          urgentOnly={urgentOnly}
        />
      </div>
      {file && (
        <>
          <div className="review-grid">
            <nav className="file-rail" aria-label="Review files">
              {list.map((f) => (
                <Button
                  key={f.id}
                  variant="ghost"
                  className="file-choice"
                  aria-pressed={file.id === f.id}
                  onClick={() => go(view, f.id)}
                >
                  <span className="pathtext">
                    {hasSeen(f) && (
                      <span className="checked" aria-label="Viewed">
                        <Check aria-hidden />
                      </span>
                    )}
                    {f.path}
                  </span>
                  {ratings && (
                    <span
                      className="rating"
                      aria-label={"Priority " + f.priority + " of 5"}
                    >
                      {f.priority}/5
                    </span>
                  )}
                  <span className="reason">
                    {blockedIds.includes(f.id) ? "Blocking comment" : f.reason}
                  </span>
                </Button>
              ))}
            </nav>
            <section className="file-pane" aria-label="File review">
              <div className="spread file-head">
                <h2 className="pathtext">
                  {file.repo}/{file.path}
                </h2>
                <div className="tools">
                  <span className="plus">
                    +{fileChanges.filter((l) => l.startsWith("+")).length}
                  </span>
                  <span className="minus">
                    −{fileChanges.filter((l) => l.startsWith("-")).length}
                  </span>
                  <TooltipButton
                    variant="ghost"
                    size="icon-sm"
                    aria-label={"Discuss " + file.path}
                    onClick={() => showAction("discuss", [])}
                  >
                    <MessageSquare aria-hidden />
                  </TooltipButton>
                  <label>
                    <Checkbox
                      checked={hasSeen(file)}
                      onCheckedChange={(v) =>
                        save({
                          ...progress,
                          viewed: v
                            ? [...viewed, file.fingerprint]
                            : viewed.filter((id) => id !== file.fingerprint),
                        })
                      }
                    />
                    Viewed
                  </label>
                </div>
              </div>
              <Patch file={file} line={focused?.line} />
              <div className="file-links">
                {focused && (
                  <Button
                    size="sm"
                    variant="link"
                    onClick={() => setView("Security")}
                  >
                    <ArrowLeft aria-hidden />
                    Back to Security
                  </Button>
                )}
                {origin ? (
                  <Button
                    variant="link"
                    size="sm"
                    onClick={() => go(origin.view, origin.file)}
                  >
                    <ArrowLeft aria-hidden />
                    Back to {current.find((f) => f.id === origin.file)?.path}
                  </Button>
                ) : (
                  related && (
                    <Button
                      variant="link"
                      size="sm"
                      onClick={() => {
                        setOrigin({ view, file: file.id });
                        select(related.id);
                        setView("All files");
                        focus(undefined);
                      }}
                    >
                      <Link2 aria-hidden />
                      Related · {related.path}
                    </Button>
                  )
                )}
                {file.id === "reserve" && (
                  <Button
                    size="sm"
                    variant="link"
                    onClick={() => setModal("history")}
                  >
                    Test feedback
                  </Button>
                )}
              </div>
              <SecurityTable
                key={file.id}
                {...tableProps}
                visible
                fileId={file.id}
                focusId={focused?.id}
              />
            </section>
          </div>
          <div className="spread review-foot">
            <div className="subdued">
              <strong>
                {list.filter(hasSeen).length} of {list.length}
              </strong>{" "}
              {view === "Suggested"
                ? "suggested "
                : view === "Since review"
                  ? "updated "
                  : ""}
              files viewed <span>· {reviewed} of 8 overall</span>
            </div>
            {next ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => go(view, next.id)}
              >
                Review next
                <ArrowRight aria-hidden />
              </Button>
            ) : view !== "All files" ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => go("All files", file.id)}
              >
                Show all files
              </Button>
            ) : null}
          </div>
        </>
      )}
      <footer className="sample-mode">
        <span>Offline demo · Sample changes and scan results</span>
        <span>Nothing is sent or merged.</span>
      </footer>
      {action && (
        <ActionDialog
          action={action}
          canBlock={!integrated}
          priorDraft={draft}
          onClose={() => setAction(undefined)}
          onSubmit={submit}
        />
      )}
      {modal === "settings" && (
        <Settings
          rules={rules}
          files={current}
          close={() => setModal(undefined)}
          onSave={(r) => {
            setRules(r);
            setModal(undefined);
            setNotice("Project priorities updated.");
          }}
        />
      )}
      {modal === "history" && (
        <Activity
          events={events}
          close={() => setModal(undefined)}
          draft={draft}
          edit={() => showAction("instructions", [])}
          resolve={(i, text) => {
            setEvents(
              events.map((e, j) => (j === i ? { ...e, resolution: text } : e)),
            );
            setNotice("Blocker resolved.");
          }}
        />
      )}
      {modal === "reset" && (
        <Panel
          title="Reset demo?"
          description="Return to revision 1 and clear the demo’s progress, activity, and settings."
          close={() => setModal(undefined)}
        >
          <div className="dialog-controls">
            <Button variant="outline" onClick={() => setModal(undefined)}>
              Cancel
            </Button>
            <Button onClick={reset}>Reset demo</Button>
          </div>
        </Panel>
      )}
      {modal === "finish" && (
        <Panel
          title={
            integrated
              ? "Integrated locally"
              : decision === "Approved"
                ? "Integrate revision"
                : "Finish review"
          }
          description={
            "Revision " +
            revision +
            " · You viewed " +
            reviewed +
            " of 8 files. Approval covers all 8."
          }
          close={() => setModal(undefined)}
        >
          {warning}
          {held && (
            <div className="info-line error">
              <CircleAlert aria-hidden />
              <p>Resolve the open blockers to continue.</p>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setModal("history")}
              >
                Review blockers
              </Button>
            </div>
          )}
          <div className="subdued">
            api → main · web → main
            <br />
            {open.length} current findings · {issues.length - open.length} fixed
          </div>
          {decision === "Changes requested" && (
            <p>Changes requested. Review a new revision before approving.</p>
          )}
          <div className="dialog-controls">
            {integrated ? (
              <Button onClick={() => setModal(undefined)}>Close</Button>
            ) : decision === "Approved" ? (
              <Button disabled={held} onClick={() => record("Integrated")}>
                Confirm integration
              </Button>
            ) : decision === "Changes requested" ? (
              revision === 1 ? (
                <Button onClick={loadFix}>Load proposed fix</Button>
              ) : (
                <Button variant="outline" onClick={() => setModal("history")}>
                  View activity
                </Button>
              )
            ) : (
              <>
                <Button
                  variant="outline"
                  onClick={() => showAction("changes", [])}
                >
                  Request changes
                </Button>
                <Button disabled={held} onClick={() => record("Approved")}>
                  Approve
                </Button>
              </>
            )}
          </div>
        </Panel>
      )}
    </>
  );
}
function Demo() {
  const [session, reset] = useState(0);
  return (
    <TooltipProvider>
      <Review
        key={session}
        reset={() => {
          try {
            localStorage.removeItem(storageKey);
          } catch {
            /* Memory only. */
          }
          reset((n) => n + 1);
        }}
      />
    </TooltipProvider>
  );
}
if (location.protocol === "file:") document.body.classList.add("standalone");
createRoot(document.getElementById("review")!).render(<Demo />);
