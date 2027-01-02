import { useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { request } from "@/shared/http";
import {
  ErrorNotice,
  QueryErrorNotice,
  Form,
  Modal,
} from "@/shared/components";
import { Button } from "@/components/ui/button";
import { TooltipButton } from "@/shared/tooltip-button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Link2, UserPlus } from "lucide-react";
import { keys } from "@/shared/query-keys";
import { useUserSession } from "@/features/auth/session";

type Member = {
  project_id: string;
  email: string;
  user_id: string;
  role: "admin" | "member";
  status: string;
  revision: number;
};

function InvitationActions({
  project,
  children,
}: {
  project: string;
  children: ReactNode;
}) {
  const router = useRouter();
  const [result, setResult] = useState<"copied" | "manual">();
  const path = router.buildLocation({
    to: "/projects/$projectId/$section",
    params: { projectId: project, section: "team" },
    search: {},
    hash: "",
  }).publicHref;
  const link = new URL(path, window.location.origin).href;
  return (
    <>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <TooltipButton
          aria-label="Copy project link"
          size="icon"
          variant="ghost"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(link);
              setResult("copied");
            } catch {
              setResult("manual");
            }
          }}
        >
          <Link2 aria-hidden />
        </TooltipButton>
        {children}
      </div>
      {result && (
        <span role="status" className="w-full text-xs text-muted-foreground">
          {result === "copied" && "Link copied. "}
          Invitees must sign in with their invited email and accept the
          invitation.
        </span>
      )}
      {result === "manual" && (
        <label className="grid w-full gap-1">
          <span role="alert">Copy the project link manually</span>
          <Input
            readOnly
            value={link}
            onFocus={(event) => event.target.select()}
          />
        </label>
      )}
    </>
  );
}

export function ProjectMembers({ project }: { project: string }) {
  const client = useQueryClient();
  const queryKey = ["project", project, "members"];
  const roster = useQuery({
    queryKey,
    queryFn: () =>
      request<{ items: Member[]; can_manage: boolean }>(
        `/projects/${encodeURIComponent(project)}/members`,
      ),
  });
  const [inviting, setInviting] = useState(false);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("member");
  const save = useMutation({
    mutationFn: (value: {
      email: string;
      role: string;
      revision: number;
      action: string;
    }) => request(`/projects/${encodeURIComponent(project)}/members`, value),
    onError: () => client.invalidateQueries({ queryKey }),
    onSuccess: async (_, input) => {
      if (input.action === "invite") {
        setInviting(false);
        setEmail("");
        setRole("member");
      }
      await client.invalidateQueries({ queryKey });
    },
  });
  const members =
    roster.data?.items.filter((m) => m.status !== "revoked") ?? [];
  const active = members.filter((m) => m.status === "active").length;
  const invited = members.filter((m) => m.status === "invited").length;
  const canManage = roster.data?.can_manage && !roster.isError;
  return (
    <section
      className="settings-panel @container"
      aria-labelledby="members-title"
    >
      <div className="section-heading">
        <h2 id="members-title" className="sr-only">
          Project members
        </h2>
        {roster.isSuccess && (
          <span className="text-sm text-muted-foreground">
            {active} active · {invited} invited
          </span>
        )}
        {canManage && (
          <InvitationActions project={project} key={project}>
            <Button
              variant="outline"
              size="sm"
              className="h-auto min-h-7 max-w-full whitespace-normal"
              onClick={() => {
                save.reset();
                setInviting(true);
              }}
            >
              <UserPlus aria-hidden className="@max-[9rem]:hidden" /> Invite
              member
            </Button>
          </InvitationActions>
        )}
      </div>
      <QueryErrorNotice query={roster} />
      {save.isError && !inviting && <ErrorNotice error={save.error} />}
      {roster.isPending && <p role="status">Loading members…</p>}
      {members.length > 0 && (
        <ul className="member-roster" aria-label="Project members">
          {members.map((m) => (
            <li key={m.email}>
              <span className="member-avatar" aria-hidden="true">
                {m.email[0]?.toUpperCase()}
              </span>
              <div className="min-w-0">
                <div className="text-sm font-medium wrap-anywhere">
                  {m.email}
                </div>
                <div className="text-xs text-muted-foreground">
                  {m.role === "admin" ? "Administrator" : "Member"}
                  <span className="capitalize sm:hidden"> · {m.status}</span>
                </div>
              </div>
              <span className="member-status hidden capitalize sm:inline">
                {m.status}
              </span>
              {canManage && (
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`Revoke access for ${m.email}`}
                  className="member-revoke text-muted-foreground hover:text-destructive"
                  disabled={save.isPending}
                  onClick={() =>
                    save.mutate({
                      email: m.email,
                      role: m.role,
                      revision: m.revision,
                      action: "revoke",
                    })
                  }
                >
                  Revoke
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {roster.isSuccess && !members.length && (
        <p className="text-sm text-muted-foreground">
          {canManage
            ? "No members yet. Invite the first project administrator."
            : "No members yet."}
        </p>
      )}
      {inviting && canManage && (
        <Modal
          title="Invite member"
          onClose={() => setInviting(false)}
          closeDisabled={save.isPending}
          closeOnEscape={!save.isPending}
        >
          <p className="text-sm leading-6 text-muted-foreground">
            The invitation appears in Harbormaster when the person signs in with
            this email address. Harbormaster does not send an email.
          </p>
          <Form
            onSubmit={() => {
              if (!roster.data?.can_manage || save.isPending) return;
              const existing = roster.data.items.find(
                (m) => m.email === email.trim().toLowerCase(),
              );
              save.mutate({
                email: email.trim(),
                role,
                revision: existing?.revision || 0,
                action: "invite",
              });
            }}
          >
            <label>
              Email address
              <Input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </label>
            <label>
              Project role
              <NativeSelect
                value={role}
                onChange={(e) => setRole(e.target.value)}
              >
                <option value="member">Member</option>
                <option value="admin">Administrator</option>
              </NativeSelect>
            </label>
            {save.isError && <ErrorNotice error={save.error} />}
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setInviting(false)}
                disabled={save.isPending}
              >
                Cancel
              </Button>
              <Button disabled={save.isPending || roster.isError}>
                Invite member
              </Button>
            </div>
          </Form>
        </Modal>
      )}
    </section>
  );
}
export function ProjectInvitations({
  project,
  children,
}: {
  project?: string;
  children?: ReactNode;
}) {
  const session = useUserSession();
  const client = useQueryClient();
  const queryKey = ["project-invitations"];
  const invitations = useQuery({
    queryKey,
    enabled: session.status === "authenticated",
    queryFn: () => request<{ items: Member[] }>("/project-invitations"),
  });
  const accept = useMutation({
    mutationFn: (m: Member) =>
      request(
        `/projects/${encodeURIComponent(m.project_id)}/accept-invitation`,
        { revision: m.revision },
      ),
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey }),
        client.invalidateQueries({ queryKey: keys.projects }),
      ]);
    },
  });
  if (session.status !== "authenticated") return children ?? null;
  const visible = invitations.data?.items?.filter(
    (m) => !project || m.project_id === project,
  );
  if (project && invitations.isPending)
    return <p role="status">Checking for an invitation…</p>;
  if (project && !visible?.length && !invitations.isError) return children;
  return (
    <section className="space-y-3" aria-label="Project invitations">
      <QueryErrorNotice query={invitations} />
      {accept.isError && <ErrorNotice error={accept.error} />}
      {!!visible?.length &&
        (project ? <h1>Project invitation</h1> : <h2>Project invitations</h2>)}
      {visible?.map((m) => (
        <div
          key={m.project_id}
          className="flex flex-wrap items-center justify-between gap-3 rounded border p-4"
        >
          <span>
            {m.project_id} · Invited as {m.role}
          </span>
          <Button disabled={accept.isPending} onClick={() => accept.mutate(m)}>
            Accept invitation
          </Button>
        </div>
      ))}
      {!visible?.length && children}
    </section>
  );
}
