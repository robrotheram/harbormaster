import { useEffect, useState, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DocumentWorkspace,
  type PageDraft,
} from "@/features/project-wiki/document-workspace";
import type { WikiNavigation } from "@/features/project-wiki/project-wiki";
import { planPath } from "@/features/project-wiki/wiki-tree";
import { reportDraft, reportMarkdown } from "@/features/analysis/report-model";
import { DeleteAction } from "./delete-action";
import { MarkdownPreview } from "@/shared/rendered-file";
import { ErrorNotice } from "@/shared/components";
import { request } from "@/shared/http";
import { endpoint, type Room } from "./room-sync";

export type DocumentDraft = PageDraft & { base: number };

function newDocument(room: Room) {
  return `# System design

## Purpose and scope
${room.brief?.trim() || "Describe the problem, who it affects, the intended outcome, and what is outside scope."}

## Architecture and data flows
Trace a representative request across components, dependencies and data stores.

## Decisions and alternatives
Record each decision, the alternatives considered, and the trade-off that drove the choice.

## Security and data handling
Identify sensitive data, trust boundaries, access rules and retention needs.

## Operations and recovery
Describe failure modes, how the team will detect them, and how service or data will be restored.

## Delivery and verification
Describe rollout and rollback. For each important requirement, specify a check, the expected result and where to find the evidence.

## Risks and open questions
List unresolved decisions, their impact and who can resolve them.`;
}

export function DesignPlan({
  active,
  hasDocument,
  navigation,
  room,
  draft,
  setDraft,
  generate,
  blocked,
  busy,
  refresh,
  children,
}: {
  children: ReactNode;
  active: boolean;
  hasDocument: boolean;
  navigation: WikiNavigation;
  room: Room;
  draft: DocumentDraft | null;
  setDraft: (draft: DocumentDraft | null) => void;
  generate: () => void;
  blocked: string;
  busy: boolean;
  refresh: () => Promise<unknown>;
}) {
  const { project } = navigation;
  const navigate = useNavigate();
  const client = useQueryClient();
  const saved = room.report ?? "",
    revision = room.report_revision ?? 0;
  const [saving, setSaving] = useState(false);
  const [receipt, setReceipt] = useState<number>();
  const [error, setError] = useState<unknown>();
  const conflict =
    draft !== null && draft.base !== revision && receipt === undefined;
  useEffect(() => {
    if (receipt !== undefined && revision >= receipt) {
      setReceipt(undefined);
      setDraft(null);
    }
  }, [receipt, revision]);
  function edit(text: string) {
    setDraft({ base: revision, text, preview: false });
    setError(undefined);
  }
  async function save() {
    if (!draft) return;
    setSaving(true);
    setError(undefined);
    try {
      const result = await request<{ report_revision: number }>(
        endpoint(project) + "/report",
        { base_revision: draft.base, markdown: draft.text },
      );
      setReceipt(result.report_revision);
      await refresh();
    } catch (e) {
      setError(e);
    } finally {
      setSaving(false);
    }
  }
  // Keep the revision receipt alive if another page opens during a save.
  if (!active) return null;
  const locked = saving || receipt !== undefined;
  const published = hasDocument && (!!saved || revision === 0);
  const tooLong =
    draft !== null && new TextEncoder().encode(draft.text).length > 24000;
  const narrative =
    (draft?.text ?? saved).trim() ||
    reportMarkdown("System design", room.brief?.trim() || "");
  const title =
    draft?.title ?? reportDraft(narrative, "System design.md").title;
  return (
    <DocumentWorkspace
      navigation={navigation}
      path={planPath}
      title={title}
      source={room.project_id}
      markdown={narrative}
      draft={draft}
      update={(changes) => draft && setDraft({ ...draft, ...changes })}
      locked={locked}
      canSave={
        !!draft &&
        !conflict &&
        !!draft.text.trim() &&
        draft.text !== saved &&
        !tooLong
      }
      save={() => void save()}
      cancel={() => {
        setDraft(null);
        setError(undefined);
      }}
      editLabel={saved ? "Edit Markdown" : "Write document"}
      edit={busy || locked ? undefined : () => edit(saved || newDocument(room))}
      actions={
        saved ? (
          <Button
            size="sm"
            variant="outline"
            disabled={!!draft}
            onClick={() => {
              const selected = window.getSelection()?.toString().trim();
              client.setQueryData(["feature-design", project], {
                design: selected && saved.includes(selected) ? selected : saved,
                design_revision: revision,
              });
              void navigate({
                to: "/projects/$projectId/$section",
                params: { projectId: project, section: "team" },
                search: { feature: "new", page: "design" },
              });
            }}
          >
            Start feature
          </Button>
        ) : (
          <Button
            size="sm"
            variant="ghost"
            disabled={!!blocked || busy}
            aria-label="Draft from room"
            title={blocked || undefined}
            onClick={generate}
          >
            <Sparkles />
            <span>
              Draft
              <span className="plan-action-context"> from room</span>
            </span>
          </Button>
        )
      }
      remove={
        published && (
          <DeleteAction
            label="Delete design plan"
            name={title}
            description="This clears the Design plan. The project’s whiteboard diagrams and tickets are kept."
            disabled={busy || locked}
            remove={async () => {
              try {
                await request(endpoint(project) + "/report", {
                  base_revision: revision,
                  markdown: "",
                });
              } finally {
                await refresh();
              }
            }}
          />
        )
      }
      notices={
        <>
          {conflict && draft && (
            <div className="space-y-2">
              <p role="status">
                The shared plan changed while you were editing. Compare the
                saved version before continuing with your draft.
              </p>
              <MarkdownPreview text={saved} />
              <Button
                variant="outline"
                onClick={() => {
                  setDraft({ ...draft, base: revision });
                  setError(undefined);
                }}
              >
                Keep editing against this version
              </Button>
            </div>
          )}
          {tooLong && (
            <p role="alert">Shorten the plan to 24,000 bytes before saving.</p>
          )}
          {!!error && <ErrorNotice error={error} />}
        </>
      }
      empty={
        !published && (
          <p className="text-sm text-muted-foreground">
            Start a design on the whiteboard or write the document here.
          </p>
        )
      }
    >
      {children}
    </DocumentWorkspace>
  );
}
