import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ErrorNotice } from "@/shared/components";
import { date } from "@/shared/format";
import { request } from "@/shared/http";
import {
  featureKey,
  featureURL,
  type Feature,
  type CandidateBuild,
} from "./feature-api";

type Props = { feature: Feature; canManage: boolean };

function BuildForm({
  feature: f,
  endpoint,
}: {
  feature: Feature;
  endpoint: string;
}) {
  const client = useQueryClient();
  const [draft, setDraft] = useState(() =>
    JSON.stringify(
      {
        candidate: f.snapshot!.number,
        app_url: "",
        expires_at: "",
        services: f.snapshot!.repositories.map(({ name, tree }) => ({
          name,
          tree,
          digest: "",
          url: "",
        })),
      },
      null,
      2,
    ),
  );
  const save = useMutation({
    mutationFn: async () => {
      let manifest;
      try {
        manifest = JSON.parse(draft);
      } catch {
        throw new Error("Enter a valid JSON build record.");
      }
      return request<Feature>(endpoint, { ...manifest, revision: f.revision });
    },
    onSuccess: () =>
      client.invalidateQueries({ queryKey: featureKey(f.project_id) }),
  });
  return (
    <details>
      <summary>Attach a test build</summary>
      <form
        className="feature-edit mt-3"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <fieldset disabled={save.isPending}>
          <label>
            Build record from CI
            <Textarea
              rows={8}
              className="font-mono"
              required
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
          </label>
          <p className="feature-hint">
            Use the deployed tree IDs and sha256 image digests from CI, HTTPS
            links without credentials, and a UTC expiry. The team can open this
            build until it expires. Replacing it requires a new candidate.
          </p>
          <div>
            <Button type="submit" size="sm">
              Attach build
            </Button>
          </div>
          {save.error && <ErrorNotice error={save.error} />}
        </fieldset>
      </form>
    </details>
  );
}

export function TestBuild({ feature: f, canManage }: Props) {
  const snapshot = f.snapshot!;
  const endpoint =
    featureURL(f.project_id) + "/" + encodeURIComponent(f.id) + "/build";
  const build = snapshot.build;
  const launch = useMutation({
    mutationFn: async (service?: string) => {
      const live = await request<CandidateBuild>(
        endpoint + "?candidate=" + snapshot.number,
      );
      const url =
        service === undefined
          ? live.app_url
          : live.services.find((s) => s.name === service)?.url;
      if (
        !url ||
        new URL(url).protocol !== "https:" ||
        Date.parse(live.expires_at) <= Date.now()
      )
        throw new Error("The test build is unavailable.");
      const link = document.createElement("a");
      link.href = url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.click();
    },
  });
  if (f.stage !== "testing" && f.stage !== "accepted") return null;
  if (!build)
    return canManage && f.stage === "testing" ? (
      <BuildForm key={snapshot.number} feature={f} endpoint={endpoint} />
    ) : null;
  const expired = Date.parse(build.expires_at) <= Date.now();
  return (
    <div className="grid min-w-0 grid-cols-1 gap-2">
      <p>
        <strong>
          {expired
            ? "Test build expired"
            : "Build record matches the candidate"}
        </strong>{" "}
        · {date(build.expires_at)}
      </p>
      {!expired && (
        <div className="feature-actions">
          <Button
            size="sm"
            disabled={launch.isPending}
            onClick={() => launch.mutate(undefined)}
          >
            Try app <ArrowUpRight />
          </Button>
          {build.services
            .filter((s) => s.url)
            .map((s) => (
              <Button
                size="sm"
                key={s.name}
                className="h-auto max-w-full whitespace-normal break-all"
                disabled={launch.isPending}
                variant="outline"
                onClick={() => launch.mutate(s.name)}
              >
                Test {s.name || "project root"} <ArrowUpRight />
              </Button>
            ))}
        </div>
      )}
      {launch.error && <ErrorNotice error={launch.error} />}
      <details>
        <summary>Deployment details</summary>
        <p className="feature-hint">
          An administrator supplied these versions. Opening a link checks the
          candidate and expiry. The running containers are not inspected.
        </p>
        <p className="wrap-anywhere">{build.app_url}</p>
        {build.services.map((s) => (
          <p key={s.name} className="wrap-anywhere">
            {s.name || "Project root"} · {s.url}{" "}
            <code className="block whitespace-normal break-all">
              {s.digest}
            </code>
          </p>
        ))}
      </details>
    </div>
  );
}
