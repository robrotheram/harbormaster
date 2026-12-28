import { request } from "@/shared/http";

export type MatrixSettings = {
  revision: number;
  bot: string;
  homeserver: string;
  status:
    | "waiting"
    | "unconfigured"
    | "connecting"
    | "connected"
    | "authentication"
    | "encryption"
    | "unreachable";
};
export const matrixApi = {
  settings: (
    input:
      | { action: "status" }
      | { action: "remove"; revision: number }
      | {
          action: "save" | "login";
          revision: number;
          bot: string;
          homeserver: string;
          token: string;
        },
    signal?: AbortSignal,
  ) => request<MatrixSettings>("/today/matrix/settings", input, signal),
  account: (
    input:
      | { action: "status" | "link" | "unlink" | "cancel"; sender?: string }
      | { action: "preview" | "approve"; claim: string },
    signal?: AbortSignal,
  ) =>
    request<{ sender?: string; code?: string; bot?: string }>(
      "/today/matrix",
      input,
      signal,
    ),
};
