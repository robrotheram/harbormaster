import { WorkerSubscriptions } from "./subscription";
import { workspacesApi } from "./api";
import {
  parseDestinations,
  profileIDs,
  profileUpdatePending,
  isGitHubOnly,
  connectionChangeNeedsStop,
} from "@/features/connection-profiles/policy";
import { useState } from "react";
import { useMutation } from "@tanstack/react-query";

import { ErrorNotice, Form, Modal } from "@/shared/components";
import { Button } from "@/components/ui/button";

import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/ui/native-select";
import {
  ProfilePicker,
  useProfileSelection,
} from "@/features/connection-profiles/profile-picker";
import type { Workspace, ConnectionPolicy } from "@/shared/types";
export function WorkspaceSettings({
  workspace,
  onClose,
  onSaved,
  initialSection = "worker",
}: {
  workspace: Workspace;
  onClose?: () => void;
  onSaved: (updated: Workspace) => void;
  initialSection?: "worker" | "subscriptions";
}) {
  const [section, setSection] = useState(initialSection);
  const selection = useProfileSelection(workspace);
  const linked = selection.ids.length > 0;
  const originalIDs = profileIDs(workspace);
  const [idle, setIdle] = useState(workspace.idle_timeout_minutes ?? 60);
  const original = originalIDs.length ? undefined : workspace.connections;
  const [preset, setPreset] = useState(
    original?.mode === "open"
      ? "open"
      : original?.mode === "allowlist"
        ? isGitHubOnly(original)
          ? "github"
          : "custom"
        : "blocked",
  );
  const [destinations, setDestinations] = useState(
    original?.destinations.join("\n") ||
      "github.com:443\nregistry.npmjs.org:443",
  );
  const localConnections: ConnectionPolicy = {
    mode:
      preset === "open"
        ? "open"
        : preset === "blocked"
          ? "blocked"
          : "allowlist",
    destinations:
      preset === "github"
        ? ["github.com:443"]
        : preset === "custom"
          ? parseDestinations(destinations)
          : [],
  };
  const connections = selection.policy ?? localConnections;
  const needsStop =
    (!linked || !!selection.policy) &&
    connectionChangeNeedsStop(workspace, connections);
  const mutation = useMutation({
    mutationFn: () =>
      workspacesApi.settings(workspace.id, {
        idle_timeout_minutes: idle,
        ...(linked ? selection.payload : { connections }),
      }),
    onSuccess: onSaved,
  });
  const hasEdits =
    idle !== (workspace.idle_timeout_minutes ?? 60) ||
    selection.ids.join(",") !== originalIDs.join(",") ||
    (!linked &&
      (localConnections.mode !== (original?.mode ?? "blocked") ||
        localConnections.destinations.join("\n") !==
          (original?.destinations ?? []).join("\n")));
  const profileUpdate = selection.selected.some((p) =>
    profileUpdatePending(workspace, p),
  );
  const canSave =
    !mutation.isPending &&
    !needsStop &&
    !selection.problem &&
    (linked || selection.admin);
  const content = (
    <>
      <div
        className="settings-tabs mb-4"
        role="group"
        aria-label="Worker settings sections"
      >
        <Button
          variant="ghost"
          className="rounded-none border-0 border-b-2 aria-pressed:border-primary"
          type="button"
          aria-pressed={section === "worker"}
          onClick={() => setSection("worker")}
        >
          General
        </Button>
        <Button
          variant="ghost"
          className="rounded-none border-0 border-b-2 aria-pressed:border-primary"
          type="button"
          aria-pressed={section === "subscriptions"}
          onClick={() => setSection("subscriptions")}
        >
          Subscriptions
        </Button>
      </div>
      {section === "subscriptions" ? (
        <WorkerSubscriptions workspace={workspace} />
      ) : (
        <Form
          onSubmit={() => {
            if (canSave) mutation.mutate();
          }}
        >
          <fieldset disabled={mutation.isPending} className="min-w-0 space-y-5">
            {onClose && <p>{workspace.name || workspace.id}</p>}
            <section className="settings-panel" aria-label="Idle shutdown">
              <label>
                <span className="settings-panel-title">
                  Automatic idle shutdown
                </span>
                <NativeSelect
                  value={idle}
                  onChange={(e) => setIdle(Number(e.target.value))}
                >
                  {[
                    0,
                    15,
                    30,
                    60,
                    120,
                    480,
                    1440,
                    ...(![0, 15, 30, 60, 120, 480, 1440].includes(idle)
                      ? [idle]
                      : []),
                  ].map((v) => (
                    <option key={v} value={v}>
                      {v === 0 ? "Never automatically stop" : v + " minutes"}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <p className="form-note">
                The timer resets when you open the worker. Active work keeps it
                running.
              </p>
            </section>
            <section
              className="settings-panel"
              aria-labelledby="worker-network-title"
            >
              <h2 id="worker-network-title" className="settings-panel-title">
                Network access
              </h2>
              <ProfilePicker selection={selection} />
              {profileUpdate && (
                <p className="form-note">
                  Save settings to apply the latest profile versions.
                </p>
              )}
              {!linked && !selection.admin && (
                <p className="form-note">
                  Select a profile to save these settings.
                </p>
              )}
              {!linked && selection.admin && (
                <>
                  <label>
                    Worker-specific access
                    <NativeSelect
                      aria-label="Worker-specific access"
                      value={preset}
                      onChange={(e) => setPreset(e.target.value)}
                    >
                      <option value="blocked">
                        Blocked — platform integrations only
                      </option>
                      <option value="github">GitHub only</option>
                      <option value="custom">Custom allowlist</option>
                      <option
                        value="open"
                        disabled={workspace.runtime_type === "firecracker"}
                      >
                        Fully open —{" "}
                        {workspace.runtime_type === "firecracker"
                          ? "unavailable in Firecracker"
                          : "unrestricted network"}
                      </option>
                    </NativeSelect>
                  </label>
                  {preset === "custom" && (
                    <>
                      <label>
                        Allowed destinations
                        <Textarea
                          rows={6}
                          value={destinations}
                          onChange={(e) => setDestinations(e.target.value)}
                          placeholder={"github.com:443\nregistry.npmjs.org:443"}
                        />
                      </label>
                      <p className="form-note">
                        One exact public hostname or IP and TCP port per line,
                        maximum 64. No URLs or wildcards. HTTP and HTTPS use the
                        proxy; public guest DNS and direct connections stay
                        blocked. Private/LAN targets are excluded in this
                        profile.
                      </p>
                    </>
                  )}
                </>
              )}
              {connections.mode === "open" ? (
                <p className="notice">
                  Fully open allows direct TCP/UDP connections and external DNS,
                  including Internet, LAN and reachable host services.
                  Destination restrictions are disabled for this worker. Project
                  storage and private worker data stay separate.
                </p>
              ) : (
                <p className="form-note">
                  Platform integrations stay available. External HTTP and HTTPS
                  traffic uses the worker proxy.
                </p>
              )}
              {needsStop && (
                <p role="status" className="notice">
                  Stop this worker before changing network access. Finish active
                  work, close terminals, then select Stop worker. Changing
                  direct networking or upgrading an older proxy requires a
                  stop/start; files and history are preserved.
                </p>
              )}
            </section>
            {mutation.isError && <ErrorNotice error={mutation.error} />}
            <div className="form-actions flex-wrap">
              {!onClose && (hasEdits || profileUpdate) && (
                <span className="mr-auto self-center text-xs text-muted-foreground">
                  {hasEdits ? "Unsaved changes" : "Profile update available"}
                </span>
              )}
              {onClose && (
                <Button variant="outline" type="button" onClick={onClose}>
                  Cancel
                </Button>
              )}
              <Button
                variant={
                  onClose || hasEdits || profileUpdate ? "default" : "outline"
                }
                disabled={!canSave}
              >
                {mutation.isPending ? "Saving…" : "Save settings"}
              </Button>
            </div>
          </fieldset>
        </Form>
      )}
    </>
  );
  if (!onClose)
    return <section aria-label="Worker settings">{content}</section>;
  return (
    <Modal
      title="Worker settings"
      onClose={onClose}
      closeDisabled={mutation.isPending}
    >
      {content}
    </Modal>
  );
}
