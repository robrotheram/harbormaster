import { useReducer, useState, type Dispatch } from "react";
import { createRoot } from "react-dom/client";
import {
  AlertTriangle,
  ArrowRight,
  Bike,
  Bot,
  Check,
  CheckCircle2,
  ChevronRight,
  CircleDashed,
  CircleX,
  Clock3,
  CodeXml,
  FileCode2,
  GitBranch,
  GitMerge,
  GitPullRequest,
  History,
  Play,
  RotateCcw,
  ShieldCheck,
  UserRound,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { TooltipButton } from "@/shared/tooltip-button";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { reserve, station } from "./station";
import { files, type Change } from "./changes";
import {
  branches,
  initial,
  readiness,
  repositories,
  routes,
  scenarios,
  update,
  versions,
  type Check as Status,
  type Repo,
  type Scenario,
  type State,
} from "./model";
import "./review.css";

type Act = Dispatch<Parameters<typeof update>[1]>;
type Page = "Try app" | "Review" | "Changes" | "CI & targets" | "History";
const questions = {
  concurrency: {
    title: "Can two riders book the last bike?",
    name: "Two riders, one bike",
    why: "The API reads the count before it saves the booking. Both riders could see one bike. CI tests each request separately.",
    file: 0,
    lines: "3–5",
    action: "Run both requests",
    expectation: "Only one rider should get a booking.",
  },
  retry: {
    title: "What if the app retries a booking?",
    name: "Retry after a timeout",
    why: "The app may lose the first reply. The API should return the original booking when Maya sends the same request again.",
    file: 2,
    lines: "3–8",
    action: "Replay request",
    expectation: "Both responses should have the same booking ID.",
  },
  client: {
    title: "What does the second rider see?",
    name: "Sold-out message",
    why: "The API now returns 409 when a station sells out. Check that the app explains what happened and removes the stale count.",
    file: 5,
    lines: "3–8",
    action: "Try an empty station",
    expectation: "Sam should see an alternative to booking here.",
  },
};
function CheckStatus({ value }: { value: Status }) {
  const Icon = {
    Passed: CheckCircle2,
    Running: Clock3,
    Failed: CircleX,
    Unavailable: CircleDashed,
  }[value];
  return (
    <span className={"inline " + value}>
      <Icon />
      {value}
    </span>
  );
}
function Ride({ test, result }: { test: Scenario; result?: boolean }) {
  const done = result !== undefined;
  const retry = test === "retry",
    client = test === "client";
  function rider(side: "left" | "right") {
    const left = side === "left";
    const booked = retry || (!client && (left || result === false));
    return (
      <div className={"rider " + side}>
        <div className="person">
          <UserRound />
        </div>
        <b>
          {retry
            ? left
              ? "First try"
              : "Retry"
            : client
              ? left
                ? "Sam"
                : "Rider app"
              : left
                ? "Maya"
                : "Sam"}
        </b>
        <small>
          {done
            ? client && !left
              ? "Sold out"
              : booked
                ? retry
                  ? "201 · B48"
                  : "201 · " + (left ? "B48" : "B49")
                : "409 · Sold out"
            : retry
              ? "trip-42"
              : client
                ? left
                  ? "Reserve"
                  : "Stale count"
                : "Ready"}
        </small>
      </div>
    );
  }
  return (
    <div className={"track " + (done ? "ran" : "")} key={test + String(done)}>
      <svg
        className="roads"
        aria-hidden="true"
        viewBox="0 0 600 150"
        preserveAspectRatio="none"
      >
        <path d="M-20 126L165 89L237 -16M396 -4L486 100L641 64M256 179L426 102L514 -10M440 163L645 121M128 -2L240 170M0 42L185 -2" />
        <path d="M-2 94L141 65L329 78L515 62L630 -4M60 164L147 -10M385 174L305 -23" />
      </svg>
      {rider("left")}
      <div className="trail">
        <ArrowRight />
      </div>
      <div className="station">
        <div>
          <Bike />
        </div>
        <b>Market Square</b>
        <small>{done || client ? "0 available" : "1 bike left"}</small>
      </div>
      <div className="trail reverse">
        <ArrowRight />
      </div>
      {rider("right")}
    </div>
  );
}

function LinkedRequest({ s, repo }: { s: State; repo: Repo }) {
  const [show, toggle] = useState(false);
  const { host, ref, source, job } = routes[repo];
  const { branch, check, merged } = s.targets[repo];
  const { head, result } = versions(s, repo);
  const api = repo === "availability-api";
  return (
    <>
      <Button
        variant="link"
        size="sm"
        className="linked"
        onClick={() => toggle(true)}
      >
        {host} {ref}
      </Button>
      <Dialog open={show} onOpenChange={toggle}>
        <DialogContent>
          <DialogTitle>
            {host} {ref} · {merged ? "Merged" : "Open"}
          </DialogTitle>
          <DialogDescription>
            Sample {api ? "merge" : "pull"} request for {repo}. Formal review
            stays in {host}.
          </DialogDescription>
          <div>
            <h3>
              {api
                ? "Reserve the last available bike"
                : "Handle sold-out stations"}
            </h3>
            <code>
              {source} @ {head} → {branch}
            </code>
          </div>
          <div className="row">
            <span>
              {job} · {result}
            </span>
            <CheckStatus value={check} />
          </div>
          <div>
            <h3>{api ? "API" : "Web"} team · Code owner</h3>
            <p>
              {api
                ? "Can we reproduce two bookings when there is only one bike left?"
                : "What will a rider see if another rider books the last bike first?"}
            </p>
          </div>
          <p className="sub">
            {merged
              ? "The provider reported a successful merge."
              : host + " decides whether this request can merge."}
          </p>
        </DialogContent>
      </Dialog>
    </>
  );
}

function Checks({ s, open }: { s: State; open: () => void }) {
  return (
    <aside>
      <div className="row">
        <h3>{s.local ? "Local targets" : "Linked reviews"}</h3>
        <Button size="sm" variant="ghost" onClick={open}>
          CI &amp; targets <ChevronRight />
        </Button>
      </div>
      {repositories.map((r) => (
        <div className="repo" key={r}>
          <div className="row">
            <strong>{r}</strong>
            {s.targets[r].merged ? (
              <span className="inline Passed">
                <GitMerge />
                Merged
              </span>
            ) : (
              <span className="inline sub">
                CI <CheckStatus value={s.targets[r].check} />
              </span>
            )}
          </div>
          <div className="row sub">
            {s.local ? <span>Local</span> : <LinkedRequest s={s} repo={r} />}
            <code>
              <GitBranch />
              {s.targets[r].branch}
            </code>
          </div>
        </div>
      ))}
      <p className="sub">
        {s.local
          ? "The reviewer approves here. The controller merges each local branch."
          : "Keep formal approval and merging in GitLab and GitHub."}
      </p>
    </aside>
  );
}

function Outcome({ test, result }: { test: Scenario; result: boolean }) {
  const message =
    test === "retry"
      ? "Both replies returned booking B48. One bike was reserved."
      : test === "client"
        ? "The app shows “No bikes left. Try another station.”"
        : result
          ? "Maya booked the bike. Sam got a sold-out response."
          : "Two bookings for one bike. Both riders got a confirmation.";
  return (
    <div role="status" className={"outcome " + (result ? "Passed" : "Failed")}>
      {result ? <CheckCircle2 /> : <AlertTriangle />}
      <strong>{message}</strong>
    </div>
  );
}

function Review({
  s,
  act,
  open,
  inspect,
  request,
  resolve,
  test,
  pick,
}: {
  resolve: () => void;
  test: Scenario;
  pick: (test: Scenario) => void;
  s: State;
  act: Act;
  open: () => void;
  inspect: (index: number, delta: boolean) => void;
  request: () => void;
}) {
  const q = questions[test],
    current = s.tested[test];
  const { remaining, failed } = readiness(s);
  const revised = test === "concurrency" && s.fixed;
  const frozen = remaining.length < 2;
  const canFix = s.feedback && !s.fixed;
  const canConfirm =
    test === "concurrency" && s.tested.concurrency === true && !s.confirmed;
  return (
    <div className="layout">
      <section>
        <div className="agent">
          <Bot />
          Agent suggestion
          <Button
            size="sm"
            variant="link"
            onClick={() => inspect(q.file, revised)}
          >
            <CodeXml />
            {files[q.file].path.split("/").at(-1)}:{revised ? "3–9" : q.lines}
          </Button>
        </div>
        <h2>{q.title}</h2>
        <p>
          {revised
            ? "The new update checks the bike count and reduces it in one step. Replay the same two requests to verify the fix."
            : q.why}
        </p>
        <Ride test={test} result={current} />
        {current !== undefined ? (
          <Outcome test={test} result={current} />
        ) : (
          <p className="expected">{q.expectation}</p>
        )}
        <div className="actions">
          {!frozen && !canFix && (
            <Button
              variant={current === undefined ? "default" : "outline"}
              onClick={() => act({ kind: "run", test })}
            >
              <Play />
              {current === undefined ? q.action : "Run again"}
            </Button>
          )}
          {!frozen && !s.blocked && (
            <Button variant={failed ? "default" : "outline"} onClick={request}>
              Request changes
            </Button>
          )}
          {canFix && (
            <Button
              onClick={() => {
                act({ kind: "fix" });
                pick("concurrency");
              }}
            >
              Load proposed fix <ArrowRight />
            </Button>
          )}
          {canConfirm && (
            <Button
              onClick={() => {
                act({ kind: "accept" });
                if (!s.blocked) open();
              }}
            >
              <Check />
              Confirm result
            </Button>
          )}
          {s.confirmed && s.blocked && (
            <Button onClick={resolve}>Resolve blocker</Button>
          )}
          {(frozen || (s.confirmed && !s.blocked)) && (
            <Button onClick={open}>
              {frozen && !remaining.length
                ? "View merge records"
                : "Continue to targets"}
              <ArrowRight />
            </Button>
          )}
        </div>
        {s.feedback && (
          <p className="note">
            {!s.blocked
              ? "Resolved"
              : s.fixed
                ? "Open blocker"
                : "Changes requested"}{" "}
            · {s.feedback}
          </p>
        )}
        {s.fixed && (
          <Button
            variant="link"
            className="changed"
            onClick={() => inspect(0, true)}
          >
            See the two files changed since feedback <ArrowRight />
          </Button>
        )}
        <details className="details">
          <summary>Environment and request log</summary>
          <p>
            Simulated app and API · Market Square fixture · candidate{" "}
            {s.candidate}. Each run resets the station. No real riders or
            services.
          </p>
          {repositories.map((r) => (
            <code key={r}>
              {r} @ {versions(s, r).result}
            </code>
          ))}
          {current !== undefined && (
            <pre>
              {test === "client"
                ? "POST /book   Sam    409 SOLD_OUT\nRider app    availability = 0"
                : test === "retry"
                  ? "POST /book   trip-42    201 B48\nPOST /book   trip-42    201 B48"
                  : "POST /book   Maya   201 B48\nPOST /book   Sam    " +
                    (current ? "409 SOLD_OUT" : "201 B49")}
            </pre>
          )}
        </details>
      </section>
      <div className="support">
        <div>
          <h3>What to test</h3>
          {scenarios.map((key) => {
            const result = s.tested[key],
              Icon =
                result === undefined
                  ? CircleDashed
                  : result
                    ? CheckCircle2
                    : CircleX;
            return (
              <Button
                key={key}
                variant="ghost"
                className="case"
                aria-pressed={test === key}
                onClick={() => pick(key)}
              >
                <Icon
                  className={
                    result === undefined ? "sub" : result ? "Passed" : "Failed"
                  }
                />
                {questions[key].name}
                <span className="sr-only">
                  {result === undefined
                    ? "Untested"
                    : result
                      ? "Passed"
                      : "Failed"}
                </span>
              </Button>
            );
          })}
          <small className="sub">
            The two-rider test is required. The other cases are suggestions.
          </small>
        </div>
        <Checks s={s} open={open} />
        {test !== "concurrency" && !s.confirmed && (
          <Button variant="outline" onClick={() => pick("concurrency")}>
            Return to required test
          </Button>
        )}
      </div>
    </div>
  );
}

type Row = { mark: string; num?: number; value: string };
function diff(file: Change, fixed: boolean, delta: boolean) {
  const from = delta ? file.first : file.before;
  const before = from ? from.split("\n") : [];
  const after = (fixed && file.revised ? file.revised : file.first).split("\n");
  // The small examples have a single edited region per file.
  let start = 0,
    end = 0;
  while (start < before.length && before[start] === after[start]) start++;
  while (
    end < before.length - start &&
    before.at(-1 - end) === after.at(-1 - end)
  )
    end++;
  const rows: Row[] = after
    .slice(0, start)
    .map((value, i) => ({ mark: " ", num: i + 1, value }));
  for (const value of before.slice(start, before.length - end))
    rows.push({ mark: "-", value });
  for (let i = start; i < after.length; i++)
    rows.push({
      mark: i < after.length - end ? "+" : " ",
      num: i + 1,
      value: after[i],
    });
  return rows;
}
const groups = {
  concurrency: "Last bike",
  retry: "Retries",
  client: "Sold out",
  generated: "Schema & generated",
};
function Changes({
  s,
  at,
  choose,
  back,
  request,
}: {
  s: State;
  at: { index: number; delta: boolean };
  choose: (index: number, delta: boolean) => void;
  back: () => void;
  request: () => void;
}) {
  const { index, delta } = at;
  const file = files[index];
  const visible = files.filter((f) => !delta || f.revised);
  return (
    <section>
      <div className="row line">
        <Button variant="outline" onClick={back}>
          Back to test
        </Button>
        {s.fixed && (
          <div className="inline">
            <Button
              variant="ghost"
              aria-pressed={delta}
              onClick={() => choose(0, true)}
            >
              Since feedback · 2
            </Button>
            <Button
              variant="ghost"
              aria-pressed={!delta}
              onClick={() => choose(index, false)}
            >
              All files · {files.length}
            </Button>
          </div>
        )}
      </div>
      <div className="files">
        <div className="paths">
          {Object.entries(groups).map(([key, label]) => {
            const matches = visible.filter((f) => f.group === key);
            if (!matches.length) return null;
            return (
              <div key={key}>
                <h4>{label}</h4>
                {matches.map((f) => (
                  <Button
                    variant="ghost"
                    key={f.path}
                    title={f.repo + "/" + f.path}
                    aria-pressed={f === file}
                    onClick={() => choose(files.indexOf(f), delta)}
                  >
                    <FileCode2 />
                    {f.path.split("/").at(-1)}
                  </Button>
                ))}
              </div>
            );
          })}
        </div>
        <div className="patch">
          <h3>
            {file.repo} / {file.path}
          </h3>
          <p className="sub">
            {delta
              ? "Previous proposal"
              : "Target · " + s.targets[file.repo].branch}{" "}
            → {versions(s, file.repo).head}
          </p>
          <pre tabIndex={0} aria-label="Example code changes">
            {diff(file, s.fixed, delta).map(({ mark, num, value }, idx) => (
              <span
                key={idx}
                className={mark === "+" ? "add" : mark === "-" ? "remove" : ""}
              >
                {String(num ?? "").padStart(2)} {mark} {value}
                {"\n"}
              </span>
            ))}
          </pre>
          {index === 0 && (
            <p>
              {s.fixed
                ? "A second request now updates zero rows and returns a sold-out response."
                : "Look at lines 3 to 5. Two transactions can read the same value before either one writes."}
            </p>
          )}
          {file.group === "generated" && (
            <p>
              Check that the published contract and generated types match the
              409 response. The agent did not review these files.
            </p>
          )}
          <div className="actions">
            <Button
              variant="outline"
              onClick={() =>
                choose(
                  files.indexOf(
                    visible[(visible.indexOf(file) + 1) % visible.length],
                  ),
                  delta,
                )
              }
            >
              Next file <ArrowRight />
            </Button>
            {!s.blocked && readiness(s).remaining.length === 2 && (
              <Button variant="outline" onClick={request}>
                Request changes
              </Button>
            )}
          </div>
        </div>
      </div>
      <p className="sub">
        The agent skipped the schema and two generated files. All {files.length}{" "}
        sample files are available here.
      </p>
    </section>
  );
}

function Targets({ s, act, back }: { s: State; act: Act; back: () => void }) {
  const { remaining, reason, ready, canMerge } = readiness(s);
  const [pending, set] = useState<{ repo: Repo; branch?: string }>();
  const landed = remaining.length === 0;
  const next = remaining[0];
  return (
    <>
      <div className="row line">
        <h2>{s.local ? "Local integration" : "Provider review"}</h2>
        <Button variant="outline" onClick={back}>
          Back to test
        </Button>
      </div>
      <p>
        {s.local
          ? "CI results are informational. After approval, integrate each target separately."
          : "Harbormaster shows CI results. GitHub and GitLab enforce each repository’s merge rules."}
      </p>
      {repositories.map((repo) => {
        const { branch, check, merged, base } = s.targets[repo];
        const { head, result } = versions(s, repo);
        const { source, job } = routes[repo];
        return (
          <section key={repo} className="destination">
            <div className="row">
              <h3 className="inline">
                <GitPullRequest />
                {repo}
              </h3>
              {s.local ? (
                <b>Local repository</b>
              ) : (
                <LinkedRequest s={s} repo={repo} />
              )}
            </div>
            <div className="branches">
              <div>
                <small>Source branch</small>
                <code>
                  {source} · {head}
                </code>
              </div>
              <ArrowRight />
              <div>
                <small>Target branch</small>
                <code>
                  {branch} · {merged ? result : base}
                </code>
              </div>
              {remaining.length === 2 && (
                <Button
                  variant="outline"
                  size="sm"
                  aria-label={"Change target for " + repo}
                  onClick={() => set({ repo, branch })}
                >
                  <GitBranch />
                  Change target
                </Button>
              )}
            </div>
            {merged ? (
              <strong className="inline Passed">
                <GitMerge />
                Merged into {branch} · {result}
              </strong>
            ) : (
              <>
                <div className="row ci">
                  <span>
                    <b>{job}</b> <small>Test merge · {result}</small>
                  </span>
                  <CheckStatus value={check} />
                </div>
                {check === "Failed" && (
                  <p className="Failed">
                    The test database failed to start. Check the service logs
                    before retrying CI.
                  </p>
                )}
                {check === "Unavailable" && (
                  <p className="Failed">
                    Could not verify the run. Check provider access.
                  </p>
                )}
                <details className="details">
                  <summary>Simulate CI or a branch update</summary>
                  <div className="actions">
                    <label>
                      CI result
                      <NativeSelect
                        aria-label={"CI result for " + repo}
                        value={check}
                        onChange={(e) =>
                          act({
                            kind: "ci",
                            repo,
                            check: e.target.value as Status,
                          })
                        }
                      >
                        {["Passed", "Running", "Failed", "Unavailable"].map(
                          (c) => (
                            <option key={c}>{c}</option>
                          ),
                        )}
                      </NativeSelect>
                    </label>
                    {remaining.length === 2 && (
                      <Button
                        variant="outline"
                        onClick={() => act({ kind: "retarget", repo, branch })}
                      >
                        Advance {branch}
                      </Button>
                    )}
                  </div>
                </details>
              </>
            )}
          </section>
        );
      })}
      <div className="decision">
        <h3>{reason}</h3>
        <p>
          {landed
            ? "Both target branches contain the changes. Deployment is separate."
            : !s.confirmed
              ? "Run the two-rider test and confirm the result before continuing."
              : s.blocked
                ? "A reviewer still needs to resolve the blocker."
                : remaining.length === 1
                  ? "The API landed with the tested tree. The web change is still open."
                  : "Land the API first so the web app can handle the new response."}
        </p>
        <div className="actions">
          {(!s.confirmed || s.blocked) && (
            <Button onClick={back}>Review behavior</Button>
          )}
          {ready && s.local && !s.approved && (
            <Button onClick={() => act({ kind: "approve" })}>
              <ShieldCheck />
              Approve local revision
            </Button>
          )}
          {canMerge && (
            <Button onClick={() => set({ repo: next })}>
              {s.local ? <GitMerge /> : <GitPullRequest />}
              {s.local
                ? "Integrate " + next
                : "Continue in " + routes[next].host}
            </Button>
          )}
        </div>
      </div>
      {pending && (
        <TargetDialog
          s={s}
          act={act}
          repo={pending.repo}
          current={pending.branch}
          close={() => set(undefined)}
        />
      )}
    </>
  );
}

function TargetDialog({
  s,
  act,
  repo,
  current,
  close,
}: {
  s: State;
  act: Act;
  repo: Repo;
  current?: string;
  close: () => void;
}) {
  const [branch, select] = useState(current);
  const route = routes[repo];
  const target = s.targets[repo].branch;
  const title = current
    ? "Change target for " + repo
    : s.local
      ? "Integrate " + repo + " locally"
      : route.host + " · " + route.ref;
  const action = current
    ? "Rebuild candidate"
    : s.local
      ? "Merge into " + target
      : "Simulate provider merge";
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>
          {current
            ? "The existing " +
              target +
              " review stays in history. A new target requires a fresh comparison and another test."
            : s.local
              ? "Merge only this repository into the selected local branch. Nothing will be published."
              : "In a connected project, you would open the original request for review and approval. This demo simulates the provider reporting a successful merge."}
        </DialogDescription>
        {current ? (
          <label>
            New target branch
            <NativeSelect
              value={branch}
              onChange={(e) => select(e.target.value)}
            >
              {branches.map((b) => (
                <option key={b}>{b}</option>
              ))}
            </NativeSelect>
          </label>
        ) : (
          <p>
            <b>{repo}</b>
            <br />
            {route.source} → {target} · {s.targets[repo].base}
          </p>
        )}
        <div className="actions">
          <Button variant="outline" onClick={close}>
            Cancel
          </Button>
          <Button
            disabled={!!current && branch === current}
            onClick={() => {
              act(
                branch
                  ? { kind: "retarget", repo, branch }
                  : { kind: "land", repo },
              );
              close();
            }}
          >
            {action}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function TryApp({ s, back }: { s: State; back: () => void }) {
  const [count, setCount] = useState(1);
  const [state, show] = useState(() => station(1));
  const warning =
    state.booked.length > count
      ? "The API accepted too many reservations."
      : state.booked.length + state.bikes !== count
        ? "The station still shows a bike that has been booked."
        : "";
  function reset(n: number) {
    setCount(n);
    show(station(n));
  }
  return (
    <section>
      <div className="row line">
        <h2 className="inline">
          <Bike /> Market Square
        </h2>
        <Button variant="outline" onClick={back}>
          Back to test
        </Button>
      </div>
      <p>
        Try bookings one at a time, then reset the station and try both at once.
        This sandbox uses the candidate’s simulated API. Your experiments leave
        the review decision unchanged.
      </p>
      <div className="row controls">
        <div className="inline">
          <NativeSelect
            aria-label="Starting bikes"
            value={count}
            onChange={(e) => reset(Number(e.target.value))}
          >
            <option value={0}>Start empty</option>
            <option value={1}>Start with 1 bike</option>
            <option value={2}>Start with 2 bikes</option>
          </NativeSelect>
          <TooltipButton
            variant="outline"
            size="icon"
            aria-label="Reset station"
            onClick={() => reset(count)}
          >
            <RotateCcw />
          </TooltipButton>
        </div>
        <Button onClick={() => show(reserve(state, ["Maya", "Sam"], s.fixed))}>
          Reserve at the same time
        </Button>
      </div>
      <div className="phones">
        {(["Maya", "Sam"] as const).map((rider) => {
          const last = state.log.findLast((entry) => entry.rider === rider);
          return (
            <section className="phone" key={rider}>
              <h3 className="inline">
                <UserRound />
                {rider}
              </h3>
              <div>
                <Bike />
                {last
                  ? last.status === 201
                    ? "Reserved · " + last.message
                    : last.message
                  : "Ready to book"}
              </div>
              <Button
                aria-label={(last ? "Retry as " : "Reserve as ") + rider}
                variant="outline"
                onClick={() => show(reserve(state, [rider], s.fixed))}
              >
                {last ? "Retry request" : "Reserve"}
              </Button>
            </section>
          );
        })}
      </div>
      <div role="status" className={warning ? "Failed" : ""}>
        <b>
          {state.booked.length} booked · {state.bikes} left
        </b>
        {warning && " · " + warning}
      </div>
      <div className="details">
        <h3>Service responses</h3>
        <p>
          rider-web → availability-api ·{" "}
          {versions(s, "availability-api").result}
        </p>
        {!state.log.length ? (
          "No requests yet."
        ) : (
          <pre>
            {state.log
              .slice(-6)
              .map(
                (l) =>
                  "POST /book   " +
                  l.rider.padEnd(5) +
                  "   " +
                  l.status +
                  " " +
                  (l.status === 409 ? "SOLD_OUT" : l.message),
              )
              .join("\n")}
          </pre>
        )}
      </div>
    </section>
  );
}

function Workspace({ local }: { local: boolean }) {
  const [s, act] = useReducer(update, local, initial);
  const [page, go] = useState<Page>("Review");
  const [test, setTest] = useState<Scenario>("concurrency");
  const [at, setAt] = useState({ index: 0, delta: false });
  const [note, write] = useState<string>();
  const resolving = s.blocked && s.confirmed;
  const { reason, failed, remaining } = readiness(s);
  const alert = failed || resolving;
  function jump(p: Page) {
    go(p);
    document.getElementById("navigation")?.scrollIntoView({ block: "nearest" });
  }
  function pick(next: Scenario) {
    setTest(next);
    jump("Review");
  }
  function inspect(index: number, delta: boolean) {
    setAt({ index, delta });
    jump("Changes");
  }
  function request() {
    write(
      s.fixed
        ? ""
        : failed
          ? "Two riders booked the last bike at Market Square. Make the stock update atomic and add a test for simultaneous requests."
          : "Please verify that two riders cannot reserve the last bike. Add a test for simultaneous requests.",
    );
  }
  return (
    <>
      <div className="row heading">
        <h1>Reserve the last bike</h1>
        <span
          role="status"
          className={
            "inline " + (alert ? "Failed" : s.confirmed ? "Passed" : "")
          }
        >
          {alert ? (
            <AlertTriangle />
          ) : s.confirmed ? (
            <CheckCircle2 />
          ) : (
            <CircleDashed />
          )}
          {reason}
        </span>
      </div>
      <nav aria-label="Candidate review" id="navigation">
        {(
          ["Review", "Try app", "Changes", "CI & targets", "History"] as Page[]
        ).map((p) => (
          <Button
            variant="ghost"
            key={p}
            aria-pressed={p === page}
            onClick={() => (p === "Changes" ? inspect(0, s.fixed) : jump(p))}
          >
            {p === "History" && <History />}
            {p}
            {p === "Changes" && (
              <span className="count">{s.fixed ? 2 : files.length}</span>
            )}
          </Button>
        ))}
        <small>Candidate {s.candidate}</small>
      </nav>
      {page === "Review" && (
        <Review
          s={s}
          act={act}
          test={test}
          pick={pick}
          resolve={() =>
            write(
              "The two-rider retest produced one booking and one sold-out response.",
            )
          }
          open={() => jump("CI & targets")}
          inspect={inspect}
          request={request}
        />
      )}
      {page === "Try app" && <TryApp s={s} back={() => jump("Review")} />}
      {page === "Changes" && (
        <Changes
          s={s}
          at={at}
          choose={inspect}
          back={() => jump("Review")}
          request={request}
        />
      )}
      {page === "CI & targets" && (
        <Targets s={s} act={act} back={() => pick("concurrency")} />
      )}
      {page === "History" && (
        <ol>
          {s.history.map((e, i) => (
            <li key={s.history.length - i}>
              <small>Candidate {e.candidate}</small>
              <div>
                <strong>{e.title}</strong>
                <p>{e.note}</p>
              </div>
            </li>
          ))}
        </ol>
      )}
      {note !== undefined && (
        <Dialog
          open
          onOpenChange={(v) => {
            if (!v) write(undefined);
          }}
        >
          <DialogContent>
            <DialogTitle>
              {resolving ? "Resolve this blocker?" : "Request changes"}
            </DialogTitle>
            <DialogDescription>
              {resolving
                ? s.feedback
                : "Record a blocker for candidate " +
                  s.candidate +
                  ". This demo keeps the note here. It starts no agent and posts nothing to a provider."}
            </DialogDescription>
            <label>
              {resolving ? "Why is this resolved?" : "Feedback for the author"}
              <Textarea
                rows={4}
                value={note}
                onChange={(e) => write(e.target.value)}
              />
            </label>
            <div className="actions">
              <Button variant="outline" onClick={() => write(undefined)}>
                {resolving ? "Keep open" : "Cancel"}
              </Button>
              <Button
                disabled={!note.trim()}
                onClick={() => {
                  act({ kind: resolving ? "resolve" : "request", text: note });
                  write(undefined);
                  if (resolving) jump("CI & targets");
                  else pick("concurrency");
                }}
              >
                {resolving ? "Record resolution" : "Record blocker"}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
      <footer>
        <span>Simulation · Switching projects resets the demo</span>
        <span>
          {remaining.length === 0
            ? "All changes integrated"
            : local
              ? "Local branches only"
              : "Sample data only"}
        </span>
      </footer>
    </>
  );
}
function Demo() {
  const [local, select] = useState(false),
    [run, reset] = useState(0);
  return (
    <TooltipProvider>
      <div className="row toolbar">
        <span className="inline">
          <Bike />
          City Bikes <ChevronRight /> Review
        </span>
        <div className="inline">
          <NativeSelect
            aria-label="Demo project"
            size="sm"
            value={String(local)}
            onChange={(e) => select(e.target.value === "true")}
          >
            <option value="false">Demo · GitHub + GitLab</option>
            <option value="true">Demo · Local only</option>
          </NativeSelect>
          <TooltipButton
            aria-label="Reset demo"
            size="icon"
            variant="ghost"
            onClick={() => reset(run + 1)}
          >
            <RotateCcw />
          </TooltipButton>
        </div>
      </div>
      <Workspace key={run + ":" + local} local={local} />
    </TooltipProvider>
  );
}
// The thread renderer supplies its own gutter. Direct file previews need one.
if (location.protocol === "file:")
  document.documentElement.classList.add("standalone");
createRoot(document.getElementById("review")!).render(<Demo />);
