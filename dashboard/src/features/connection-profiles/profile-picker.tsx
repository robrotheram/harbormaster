import { useState } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { usePlatformAdmin } from "@/features/auth/session";
import { QueryErrorNotice } from "@/shared/components";
import type { GlobalConnectionProfile, Workspace } from "@/shared/types";
import { useConnectionProfiles } from "./api";
import { combinedPolicy, profileIDs, profileUpdatePending } from "./policy";

export function useProfileSelection(worker?: Workspace) {
  const query = useConnectionProfiles();
  const admin = usePlatformAdmin();
  const [ids, setIDs] = useState(() => profileIDs(worker));
  const profiles = query.data ?? [];
  const selected = profiles.filter((p) => ids.includes(p.id));
  const missing = ids.filter((id) => !selected.some((p) => p.id === id));
  const policy = missing.length ? undefined : combinedPolicy(selected);
  const destinations = policy?.destinations ?? [];
  const allowOpen = admin && worker?.runtime_type !== "firecracker";
  let problem = "";
  if (ids.length && !query.isSuccess) {
    problem = query.isPending
      ? "Loading selected profiles…"
      : "Selected profiles could not be checked.";
  } else if (missing.length) {
    problem = "Remove unavailable profiles before continuing.";
  } else if (ids.length && !policy) {
    problem =
      "Only allowlists can be combined. Remove the blocked or open profile.";
  } else if (policy?.mode === "open" && !allowOpen) {
    problem = "Choose a restricted profile for this worker.";
  } else if (ids.length > 32) {
    problem = "Select up to 32 profiles.";
  } else if (destinations.length > 120) {
    problem = "Select fewer profiles to stay within 120 unique destinations.";
  }
  function toggle(profile: GlobalConnectionProfile) {
    if (ids.includes(profile.id)) {
      setIDs(ids.filter((id) => id !== profile.id));
    } else if (profile.policy.mode === "allowlist") {
      const allowlists = selected.filter((p) => p.policy.mode === "allowlist");
      setIDs([...missing, ...allowlists.map((p) => p.id), profile.id].sort());
    } else {
      setIDs([profile.id]);
    }
  }
  const payload =
    ids.length === 1
      ? { connection_profile_id: ids[0] }
      : ids.length
        ? { connection_profile_ids: ids }
        : {};
  return {
    query,
    profiles,
    selected,
    ids,
    setIDs,
    missing,
    policy,
    destinations,
    allowOpen,
    problem,
    toggle,
    payload,
    worker,
    admin,
  };
}

export function ProfilePicker({
  selection,
}: {
  selection: ReturnType<typeof useProfileSelection>;
}) {
  const {
    query,
    profiles,
    ids,
    setIDs,
    missing,
    destinations,
    allowOpen,
    problem,
    toggle,
    worker,
  } = selection;
  return (
    // Radix adds a transparent input beside each checkbox inside forms.
    <fieldset className="min-w-0 space-y-2 [&_input[aria-hidden=true]]:hidden">
      <legend className="mb-1 text-sm font-medium">
        Global connection profiles
      </legend>
      <p className="form-note">
        Combine allowlists. A blocked or open profile replaces the other
        selections.
      </p>
      {profiles.length > 0 && (
        <div className="max-h-60 divide-y overflow-y-auto rounded-md border">
          {profiles.map((profile) => {
            const checked = ids.includes(profile.id);
            const disabled =
              !checked && profile.policy.mode === "open" && !allowOpen;
            const pending =
              worker && checked && profileUpdatePending(worker, profile);
            return (
              <label
                key={profile.id}
                className="min-h-11 cursor-pointer px-3 py-2 hover:bg-muted/60 has-[[data-state=checked]]:bg-muted/50 has-disabled:cursor-default has-disabled:text-muted-foreground"
              >
                <Checkbox
                  aria-label={profile.name}
                  checked={checked}
                  disabled={disabled || !query.isSuccess}
                  onCheckedChange={() => toggle(profile)}
                />
                <span className="min-w-0 flex-1 wrap-anywhere">
                  {profile.name}{" "}
                  <span className="text-xs font-normal text-muted-foreground">
                    v{profile.revision}
                    {pending && " · update available"}
                  </span>
                  {checked && profile.description && (
                    <span className="block text-xs font-normal text-muted-foreground">
                      {profile.description}
                    </span>
                  )}
                </span>
                <span className="max-w-[40%] text-right text-xs font-normal wrap-anywhere text-muted-foreground">
                  {profile.policy.mode === "allowlist"
                    ? `${profile.policy.destinations?.length ?? 0} allowed`
                    : profile.policy.mode === "open"
                      ? "Unrestricted"
                      : "Blocked"}
                </span>
              </label>
            );
          })}
        </div>
      )}
      {query.isSuccess &&
        missing.map((id) => (
          <label key={id} className="wrap-anywhere">
            <Checkbox
              checked
              onCheckedChange={() =>
                setIDs(ids.filter((other) => other !== id))
              }
            />
            Unavailable profile ({id})
          </label>
        ))}
      <QueryErrorNotice query={query} retrying={query.isFetching} />
      {problem && (
        <p role="status" className="form-note">
          {problem}
        </p>
      )}
      {destinations.length > 0 && (
        <details open={destinations.length <= 3} key={ids.join(",")}>
          <summary className="text-sm">
            {destinations.length} allowed{" "}
            {destinations.length === 1 ? "destination" : "destinations"}
          </summary>
          <ul className="mt-2 max-h-40 overflow-y-auto break-all font-mono text-xs leading-5">
            {destinations.map((host, index) => (
              <li key={index}>{host}</li>
            ))}
          </ul>
        </details>
      )}
    </fieldset>
  );
}
