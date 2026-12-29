import { useQuery } from "@tanstack/react-query";
import { privateContentOptions } from "@/shared/private-content";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { LockKeyhole, LoaderCircle } from "lucide-react";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";

import { datasetAPI, type DataSource, type S3Settings } from "./api";
import { DataError } from "./data-state";

export const sourceLabels = {
  postgresql: "PostgreSQL",
  elasticsearch: "Elasticsearch",
  s3: "S3",
  snowflake: "Snowflake",
};

type Kind = DataSource["kind"];
type Field = {
  name: string;
  label: string;
  secret?: boolean;
  optional?: boolean;
  example?: string;
};
const fields: Record<Kind, Field[]> = {
  postgresql: [
    {
      name: "url",
      label: "Connection string",
      secret: true,
      example: "postgresql://user:••••@host/db",
    },
  ],
  elasticsearch: [
    {
      name: "url",
      label: "Endpoint",
      example: "https://search.example.org:9200",
    },
    { name: "api_key", label: "Encoded API key", secret: true },
  ],
  s3: [
    { name: "bucket", label: "Bucket" },
    { name: "region", label: "Region", example: "eu-west-2" },
    { name: "access_key", label: "Access key ID", secret: true },
    { name: "secret_key", label: "Secret access key", secret: true },
    {
      name: "session_token",
      label: "Session token",
      secret: true,
      optional: true,
    },
    {
      name: "url",
      label: "Custom endpoint",
      example: "https://objects.example.org",
      optional: true,
    },
  ],
  snowflake: [
    {
      name: "url",
      label: "Account URL",
      example: "https://org-account.snowflakecomputing.com",
    },
    { name: "token", label: "Bearer token", secret: true },
    { name: "warehouse", label: "Warehouse" },
    { name: "role", label: "Role", optional: true },
    { name: "database", label: "Database", optional: true },
    { name: "schema", label: "Schema", optional: true },
  ],
};

export type ConnectionAction =
  | { mode: "add"; kind: Kind }
  | { mode: "replace" | "delete"; item: DataSource & { label: string } };

type FormProps = {
  project: string;
  action: ConnectionAction;
  close: () => void;
  done: (item?: DataSource) => void;
  onBusy: (busy: boolean) => void;
};
export function ConnectionForm(props: FormProps) {
  const { project, action } = props;
  const id =
    action.mode === "replace" && action.item.kind === "s3"
      ? action.item.id
      : "";
  const settings = useQuery({
    ...privateContentOptions,
    queryKey: ["project", project, "s3-settings", id],
    enabled: !!id,
    queryFn: ({ signal }) => datasetAPI(project).s3Settings(id, signal),
    retry: false,
  });
  if (id) {
    if (settings.isError)
      return (
        <DataError
          error={settings.error}
          retry={() => void settings.refetch()}
        />
      );
    if (!settings.data) return <p role="status">Loading S3 settings…</p>;
  }
  return (
    <ConnectionFields
      key={id}
      {...props}
      settings={id ? settings.data : undefined}
    />
  );
}
function ConnectionFields({
  settings,
  project,
  action,
  close,
  done,
  onBusy,
}: FormProps & { settings?: S3Settings }) {
  const item = action.mode === "add" ? undefined : action.item;
  const kind = action.mode === "add" ? action.kind : action.item.kind;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [anonymous, setAnonymous] = useState(settings?.anonymous ?? false);
  const [replaceKeys, setReplaceKeys] = useState(false);
  const keep = !!settings && !settings.anonymous && !anonymous && !replaceKeys;
  const deleting = action.mode === "delete";
  return (
    <form
      autoComplete="off"
      className="@container grid min-w-0 gap-4 text-sm"
      onSubmit={async (event) => {
        event.preventDefault();
        if (busy) return;
        const form = event.currentTarget;
        const values = new FormData(form);
        setBusy(true);
        onBusy(true);
        setError(undefined);
        try {
          const api = datasetAPI(project);
          if (action.mode === "delete") {
            await api.deleteSource(action.item.id);
            done();
          } else {
            const name = String(values.get("name")).trim();
            values.delete("name");
            const connection = Object.fromEntries(values);
            const saved = await api.saveSource({
              id: item?.id,
              ...(keep ? { keep_credentials: true } : {}),
              name,
              kind,
              connection: {
                ...connection,
                ...(kind === "s3"
                  ? {
                      path_style: keep
                        ? settings.path_style
                        : values.has("path_style"),
                      anonymous,
                    }
                  : {}),
              },
            });
            form.reset();
            done(saved);
          }
        } catch (err) {
          setError(err);
        } finally {
          setBusy(false);
          onBusy(false);
        }
      }}
    >
      {deleting ? (
        <p>
          Delete{" "}
          <strong className="[overflow-wrap:anywhere]">{item?.label}</strong>{" "}
          and its saved credentials? Imported datasets will stay in this
          project.
        </p>
      ) : (
        <>
          <p className="flex items-start gap-2 text-sm text-muted-foreground">
            <LockKeyhole
              className="mt-0.5 size-4 shrink-0"
              aria-hidden="true"
            />
            {settings
              ? "Changes apply to future imports. Existing datasets stay unchanged."
              : item
                ? "Re-enter all settings. Saved credentials cannot be displayed."
                : "Private to your account in this project. Credentials are encrypted."}
          </p>
          <label className="grid gap-1">
            Connection name
            <Input
              name="name"
              required
              maxLength={100}
              defaultValue={item?.name}
              placeholder="Weekly sales"
            />
          </label>
          {kind === "s3" && (
            <label className="flex items-center gap-2">
              <Checkbox
                checked={anonymous}
                onCheckedChange={(checked) => setAnonymous(checked === true)}
              />
              Public bucket (no AWS credentials)
            </label>
          )}
          {settings && !settings.anonymous && !anonymous && (
            <label className="flex items-center gap-2">
              <Checkbox
                checked={replaceKeys}
                onCheckedChange={(value) => setReplaceKeys(value === true)}
              />{" "}
              Change destination or replace credentials
            </label>
          )}
          <div key={kind} className="grid min-w-0 gap-4 @md:grid-cols-2">
            {fields[kind]
              .filter(
                (field) =>
                  !(kind === "s3" && (anonymous || keep) && field.secret),
              )
              .map((field) => (
                <label
                  key={field.name + String(keep)}
                  className={
                    [
                      "url",
                      "api_key",
                      "secret_key",
                      "session_token",
                      "token",
                    ].includes(field.name)
                      ? "col-span-full grid min-w-0 gap-1"
                      : "grid min-w-0 gap-1"
                  }
                >
                  {field.label}
                  {field.optional ? " (optional)" : ""}
                  <Input
                    name={field.name}
                    readOnly={keep}
                    defaultValue={
                      settings &&
                      (field.name === "bucket" ||
                        field.name === "region" ||
                        field.name === "url")
                        ? settings[field.name]
                        : undefined
                    }
                    required={!field.optional}
                    type={
                      field.secret
                        ? "password"
                        : field.name === "url"
                          ? "url"
                          : "text"
                    }
                    autoComplete={field.secret ? "new-password" : "off"}
                    spellCheck={false}
                    autoCapitalize="none"
                    placeholder={field.example}
                  />
                </label>
              ))}
            {kind === "s3" && (
              <label className="col-span-full flex items-center gap-2">
                <Checkbox
                  key={String(keep)}
                  name="path_style"
                  disabled={keep}
                  defaultChecked={settings?.path_style}
                />
                Use path-style addressing
              </label>
            )}
          </div>
          <p className="text-xs leading-5 text-muted-foreground">
            {keep
              ? "Saved credentials will be kept. Changing the destination requires new credentials."
              : kind === "s3" && anonymous
                ? "Only publicly readable objects can be imported. Requests are unsigned."
                : "Use read-only credentials and a public TLS endpoint. Access is checked on import."}
          </p>
        </>
      )}
      {!!error && <DataError error={error} />}
      <div className="flex flex-wrap justify-end gap-2">
        {item && (
          <Button
            variant="outline"
            type="button"
            onClick={close}
            disabled={busy}
          >
            Cancel
          </Button>
        )}
        <Button variant={deleting ? "destructive" : "default"} disabled={busy}>
          {busy && <LoaderCircle className="animate-spin" aria-hidden="true" />}
          {deleting
            ? "Delete connection"
            : item
              ? settings
                ? "Save changes"
                : "Replace connection"
              : "Save connection"}
        </Button>
      </div>
    </form>
  );
}

export function ImportTarget({ kind }: { kind: Exclude<Kind, "s3"> }) {
  if (kind === "elasticsearch")
    return (
      <div className="grid min-w-0 basis-full gap-3 text-sm sm:grid-cols-2">
        <label className="grid gap-1">
          Index
          <Input name="index" required />
        </label>
        <label className="grid gap-1">
          Fields, separated by commas
          <Input name="fields" required placeholder="timestamp, message" />
        </label>
        <label className="grid gap-1 sm:col-span-2">
          Query JSON (optional)
          <Textarea
            name="query"
            spellCheck={false}
            placeholder='{"match_all": {}}'
          />
        </label>
      </div>
    );
  return (
    <label className="grid min-w-0 basis-full gap-1 text-sm">
      SQL query
      <Textarea
        className="min-h-40 bg-muted/25 p-3 font-mono leading-relaxed"
        spellCheck={false}
        name="sql"
        required
        placeholder="SELECT * FROM sales LIMIT 100"
      />
    </label>
  );
}

export function readTarget(form: HTMLFormElement, kind: Exclude<Kind, "s3">) {
  const data = new FormData(form);
  if (kind !== "elasticsearch") return { sql: data.get("sql") };
  const query = String(data.get("query")).trim();
  try {
    return {
      index: data.get("index"),
      fields: String(data.get("fields"))
        .split(",")
        .map((f) => f.trim()),
      query: query ? JSON.parse(query) : undefined,
    };
  } catch {
    throw new Error("Enter a valid Elasticsearch query in JSON.");
  }
}
