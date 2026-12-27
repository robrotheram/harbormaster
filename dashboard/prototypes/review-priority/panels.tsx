import { useState, type ReactNode } from "react";
import { Check, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { TooltipButton } from "@/shared/tooltip-button";
import type { PathRule, Revision, ReviewFile } from "./model";

export function Panel({
  title,
  description,
  close,
  children,
}: {
  title: string;
  description: string;
  close: () => void;
  children: ReactNode;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent className="review-modal">
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
        {children}
      </DialogContent>
    </Dialog>
  );
}

export function Settings({
  rules,
  files,
  onSave,
  close,
}: {
  rules: PathRule[];
  files: ReviewFile[];
  onSave: (rules: PathRule[]) => void;
  close: () => void;
}) {
  const [list, setList] = useState(rules);
  const [repo, setRepo] = useState("web");
  const [path, setPath] = useState("ui/");
  const [priority, setPriority] = useState(4);
  const rulePath = path.trim().replace(/\/+$/, "");
  const valid =
    !!rulePath &&
    !rulePath.startsWith("/") &&
    !rulePath.split("/").some((p) => p === "." || p === ".." || !p) &&
    !/[?*\\]/.test(rulePath);
  const matched = files.filter(
    (f) =>
      f.repo === repo &&
      (f.path === rulePath || f.path.startsWith(rulePath + "/")),
  );
  return (
    <Panel
      title="Project priorities"
      description="Give a file or directory a minimum rating. These rules only raise priority."
      close={close}
    >
      {!!list.length && (
        <div className="minima">
          {list.map((r, i) => (
            <div className="spread" key={r.repo + r.path}>
              <span className="pathtext">
                {r.repo}/{r.path}
              </span>
              <span className="pair">
                {r.priority}/5
                <TooltipButton
                  size="icon-sm"
                  variant="ghost"
                  aria-label={"Remove " + r.path}
                  onClick={() => setList(list.filter((_, j) => i !== j))}
                >
                  <Trash2 />
                </TooltipButton>
              </span>
            </div>
          ))}
        </div>
      )}
      <form
        className="dialog-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!valid) return;
          setList([
            ...list.filter(
              (r) => r.repo !== repo || r.path.replace(/\/+$/, "") !== rulePath,
            ),
            { repo, path: path.trim(), priority },
          ]);
          setPath("");
        }}
      >
        <div className="setting-line">
          <label>
            Repository
            <NativeSelect
              value={repo}
              onChange={(e) => setRepo(e.target.value)}
            >
              {["api", "web", "ops"].map((r) => (
                <option key={r}>{r}</option>
              ))}
            </NativeSelect>
          </label>
          <label>
            File or directory
            <Input value={path} onChange={(e) => setPath(e.target.value)} />
          </label>
          <label>
            Priority
            <NativeSelect
              value={priority}
              onChange={(e) => setPriority(Number(e.target.value))}
            >
              {[3, 4, 5].map((n) => (
                <option key={n} value={n}>
                  {n}/5
                </option>
              ))}
            </NativeSelect>
          </label>
        </div>
        <div className="spread">
          <span className="subdued" role="status">
            {valid
              ? matched.length + " matching files in this revision"
              : path
                ? "Enter a relative path without wildcards."
                : "Enter a file or directory."}
          </span>
          <Button size="sm" variant="outline" type="submit" disabled={!valid}>
            Add rule
          </Button>
        </div>
      </form>
      <div className="dialog-controls">
        <Button variant="ghost" onClick={close}>
          Cancel
        </Button>
        <Button onClick={() => onSave(list)} disabled={list === rules}>
          Save priorities
        </Button>
      </div>
    </Panel>
  );
}

export type EventItem = {
  title: string;
  revision: Revision;
  body: string;
  finding?: string;
  fileId?: string;
  block?: boolean;
  resolution?: string;
};
export function Activity({
  events,
  resolve,
  draft,
  edit,
  close,
}: {
  events: EventItem[];
  resolve: (i: number, text: string) => void;
  draft: string;
  edit: () => void;
  close: () => void;
}) {
  const [target, setTarget] = useState<number>();
  const [reason, setReason] = useState("");
  return (
    <Panel
      title="Review activity"
      description="Demo actions stay in this session. Reloading clears the activity."
      close={close}
    >
      {draft && (
        <section className="entry">
          <div className="spread">
            <h3>Private draft</h3>
            <Button variant="outline" size="sm" onClick={edit}>
              Edit draft
            </Button>
          </div>
          <p>{draft}</p>
        </section>
      )}
      {events.map((entry, i) => (
        <section className="entry" key={i}>
          <div className="spread">
            <h3>{entry.title}</h3>
            <span className="subdued">
              Revision {entry.revision}
              {entry.finding ? " · " + entry.finding : ""}
            </span>
          </div>
          <p>{entry.body}</p>
          {entry.resolution ? (
            <>
              <span className="pair" style={{ color: "var(--green)" }}>
                <Check />
                Resolved
              </span>
              <p>{entry.resolution}</p>
            </>
          ) : (
            entry.block &&
            (target === i ? (
              <form
                className="dialog-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (reason.trim()) {
                    resolve(i, reason.trim());
                    setTarget(undefined);
                    setReason("");
                  }
                }}
              >
                <label>
                  Resolution
                  <Textarea
                    autoFocus
                    required
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                  />
                </label>
                <div className="dialog-controls">
                  <Button
                    variant="ghost"
                    type="button"
                    onClick={() => setTarget(undefined)}
                  >
                    Keep open
                  </Button>
                  <Button disabled={!reason.trim()}>Confirm resolution</Button>
                </div>
              </form>
            ) : (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setTarget(i);
                  setReason("");
                }}
              >
                Resolve blocker
              </Button>
            ))
          )}
        </section>
      ))}
    </Panel>
  );
}

export function Patch({ file, line }: { file: ReviewFile; line?: number }) {
  let before = file.start,
    after = file.start;
  return (
    <div aria-label={"Diff for " + file.path} role="region" className="patch">
      {file.diff.split("\n").map((change, i) => {
        const op = change[0],
          prior = op === "+" ? null : before++,
          next = op === "-" ? null : after++;
        return (
          <div
            key={i}
            className={
              "diff-line " + (op === "+" ? "plus" : op === "-" ? "minus" : "")
            }
            data-focus={(!!line && line === next) || undefined}
          >
            <span>{prior}</span>
            <span>{next}</span>
            <span className="sign">{op}</span>
            <code>{change.slice(1)}</code>
          </div>
        );
      })}
    </div>
  );
}
