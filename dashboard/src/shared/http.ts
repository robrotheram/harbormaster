const messages: Record<string, string> = {
  PROJECT_ALREADY_EXISTS:
    "You already have a project. Refresh Projects to see it.",
  INVALID_PROJECT_PLAN:
    "Check the project file version, task fields and dependencies.",
  INVALID_DATA_CONNECTION:
    "Check the connection details. Use a public HTTPS endpoint or a PostgreSQL URL with a username, password and database.",
  INVALID_PUBLIC_BUCKET:
    "Check that the connection still points to the same public bucket. Reopen it and try again.",
  INVALID_DATA_TARGET:
    "Use a SELECT or WITH query, a valid index and fields, or a CSV or Parquet object key.",
  CONNECTION_SECRET_UNAVAILABLE:
    "Could not access the encrypted connection. Contact your administrator.",
  DATA_SOURCE_LIMIT:
    "The snapshot exceeds 10,000 rows or 16 MiB. Ask the operator to narrow the query.",
  DATA_SOURCE_EMPTY:
    "The source returned no data. Check the file or query and try again.",
  DATA_SOURCE_BUSY: "Other imports are running. Try again shortly.",
  DATA_SOURCE_NOT_FOUND:
    "This source is no longer available. Refresh Datasets.",
  DATA_SOURCE_UNAVAILABLE:
    "Could not read the source. Check the connection, read permissions and import settings.",
  BUILD_SPACE_WORKER_CONFLICT:
    "This workspace uses a different worker. Choose a chat on the same worker or start a new workspace.",
  BUILD_SPACE_CONFLICT:
    "This thread already belongs to a workspace. Refresh Workspaces to find it.",
  PRIVATE_INSTRUCTIONS_REQUIRED:
    "This task has changed hands. Send a new message to continue with your own instructions.",
  FEATURE_DESIGN_CHANGED:
    "The published plan changed. Compare and adopt the current design or remove the selection before saving.",
  REVIEW_CI_REQUIRED:
    "Linked CI builds must pass. Check the results in the ticket and try again.",
  REVIEW_CI_MISMATCH:
    "Publish the current changes and check that the linked request matches the source and target branches.",
  REVIEW_LINKS_UNCONFIRMED:
    "A project administrator must confirm the linked repositories and requests in CI & targets.",
  FEATURE_TARGET_LOCKED:
    "Wait for active work to finish. After integration starts, use a new feature to target another branch.",
  REVIEW_PRIORITIES_CHANGED:
    "Someone updated the review priorities. Check the latest list and try again.",
  REVIEW_FINDING_CHANGED:
    "This finding changed or expired. Refresh Security and check your draft before sending.",
  REVIEW_POLICY_CHANGED:
    "The project review policy changed. Refresh before saving again.",
  PROVIDER_REVIEW_REQUIRED:
    "This project uses GitHub or GitLab for approval and merging.",
  FEATURE_BUILD_EXPIRED:
    "The test build expired. Prepare a new candidate with a current build.",
  PROVIDER_MERGES_PENDING:
    "Every changed repository needs a merged request for the reviewed branch and source revision.",
  PROVIDER_TREE_UNVERIFIED:
    "Could not verify the merged trees. Fetch the merge commits into the local repositories without moving the target branches, then retry. If the trees differ, prepare a new candidate.",
  FEATURE_CHANGED:
    "The feature changed or the task is already linked. Check the latest work and try again.",
  FEATURE_OWNER_REQUIRED:
    "Only the feature owner or a project administrator can do this.",
  FEATURE_WORK_LIMIT: "A feature can include up to 16 tasks.",
  FEATURE_INVALID_TASK:
    "Link an open software task. Only unstarted or discarded work can be removed.",
  FEATURE_CANDIDATE_UNAVAILABLE:
    "Cannot assemble the candidate. Check the project reader, worker and worktrees.",
  FEATURE_SOURCE_TOO_LARGE:
    "This candidate exceeds the 16 MiB source export limit. Use a test environment with the listed versions.",
  FEATURE_CANDIDATE_STALE:
    "The code or Main changed. Ask the owner to prepare a new candidate and test it again.",
  FEATURE_TEST_REQUIRED:
    "Open the linked feature and record a passing test before approving or integrating this task.",
  FEATURE_REVIEWER_REQUIRED:
    "Choose an active tester who is neither the owner nor a controller for this change.",
  FEATURE_NOT_READY:
    "Each linked task needs a finished worktree run. Remove abandoned tasks and finish the remaining work first.",
  FEATURE_SCOPE_CHANGED:
    "The candidate changes services outside the brief. Update the scope or remove those changes, then prepare a new test.",
  FEATURE_NOT_INTEGRATED:
    "Integrate every linked task at its tested revision before recording this step.",
  FEATURE_FULL: "This feature has reached its history limit.",
  REVIEW_DISCUSSION_CHANGED:
    "The discussion changed. Check the latest replies and try again.",
  REVIEW_DISCUSSION_FULL: "This discussion has reached its storage limit.",
  INVALID_BOARD_NOTE:
    "Enter a note of up to 600 characters at a point on the diagram.",
  BOARD_NOTE_CHANGED:
    "A teammate changed or removed this note. Your draft is still here. Reopen the note to see its latest version.",
  INVALID_DESIGN_PROPOSAL:
    "Enter a single-line title and a description within the proposal limits.",
  INVALID_DESIGN_COMMENT: "Enter a comment of up to 4,000 bytes.",
  DESIGN_SUGGESTION_CHANGED:
    "A teammate changed this proposal. Review the latest version before continuing.",
  DESIGN_PLAN_REQUIRED: "Describe the design before asking for a document.",
  INVALID_PLAN_REPORT: "Keep the design plan under 24,000 bytes.",
  PLAN_REPORT_CHANGED:
    "Another participant saved the plan. Compare their version with your draft before saving.",
  INVALID_DESIGN_DOCUMENT:
    "The worker could not draft a structured design document. Try again or write it in Markdown.",
  INVALID_DESIGN_REPLY:
    "The model returned an incomplete design. Your message is still here. Send it again to retry.",
  DESIGN_THREAD_CONFLICT:
    "This conversation changed. Check the current thread and try again.",
  DESIGN_ROOM_CHANGED:
    "The board changed. Review the latest revision and try again.",
  DESIGN_CONTEXT_TOO_LARGE:
    "This sketch exceeds the worker instruction limit. Simplify the drawing or select a smaller part for your question.",
  INVALID_DESIGN_SCENE:
    "The board supports shapes, lines, frames, freehand drawings and text, up to 4,000 elements.",
  DESIGN_WORKER_REJECTED_REQUEST:
    "The worker rejected the design request. Your message is still here. Check that the worker image supports this version of Design room.",
  DESIGN_ASSISTANT_UNAVAILABLE:
    "The worker could not return a design proposal. Check that it is running, has a model connection and uses an image with design room support.",
  INVALID_DATASET:
    "DuckDB could not read this file. Check the CSV or Parquet format.",
  INVALID_DATASET_UPLOAD: "Choose a CSV or Parquet file of at most 1 GiB.",
  DATASET_TOO_LARGE: "The file exceeds the upload limit or remaining storage.",
  ANALYSIS_STORAGE_LIMIT: "The analysis storage limit has been reached.",
  ANALYSIS_UPLOAD_BUSY: "Another dataset upload is in progress.",
  ANALYSIS_QUERY_BUSY:
    "The worker is running another data query. Try again when it finishes.",
  ANALYSIS_QUERY_TIMEOUT:
    "The data query timed out. Try fewer columns or a smaller selection.",
  ANALYSIS_QUERY_FAILED:
    "The worker could not read these rows. Check the file and filter values.",
  PROJECT_DATASETS_UNAVAILABLE:
    "Project datasets require shared project storage and an updated worker image.",
  ANALYSIS_ENGINE_UNAVAILABLE: "This worker image lacks the analysis engine.",
  ANALYSIS_UNKNOWN_FIELD: "A requested field is absent from this dataset.",
  ANALYSIS_SCHEMA_TOO_WIDE:
    "The dataset schema exceeds the worker's column or schema size limit.",
  ANALYSIS_DATA_UNAVAILABLE: "The source data is unavailable on this worker.",
  ANALYSIS_ARTIFACT_UNAVAILABLE:
    "The visualization is unavailable on this worker.",
  INVALID_VISUALIZATION_TITLE:
    "Enter a title of 1 to 200 characters on one line.",
  INVALID_VISUALIZATION_DESCRIPTION:
    "Enter a description of 2,000 characters or fewer.",
  INVALID_ANALYSIS_CURSOR:
    "The page cursor expired or the query changed. Return to the first page.",
  ANALYSIS_RESPONSE_TOO_LARGE:
    "The response exceeds the transfer limit. Try fewer columns.",
  ANALYSIS_ROW_TOO_WIDE:
    "A row exceeds the transfer limit. Choose fewer columns.",
  PROJECT_ISOLATED_WORKERS_REQUIRED:
    "This deployment uses a shared worker across projects. Ask the operator to configure project-isolated workers before running or opening private output with project membership.",
  PROJECT_ADMIN_REQUIRED: "A project administrator must make this change.",
  MEMBERSHIP_CONFLICT:
    "Membership changed, or this would remove the last active administrator. Refresh the member list before trying again.",
  AGENT_CONTROLLER_REQUIRED:
    "Only the current controller can instruct or stop this agent. Open Details to claim unassigned control or ask the controller to transfer it.",
  ASSIGNED_REVIEWER_REQUIRED:
    "Only the assigned reviewer can decide this output revision.",
  ACTIVE_MEMBER_REQUIRED: "Choose an active member of this project.",
  STOP_RUN_BEFORE_HANDOFF:
    "Stop the current run before transferring control or changing its reviewer.",
  CONTROLLER_OR_ADMIN_REQUIRED:
    "The controller or a project administrator must make this change.",
  HISTORY_EXPORT_INCOMPLETE:
    "The history export did not finish correctly. No file was downloaded. Check that the worker is running, then try exporting again.",
  EVIDENCE_UNAVAILABLE:
    "This saved file could not be read. Check the worker's status and try again.",
  EVIDENCE_READ_BUDGET_EXCEEDED:
    "This file is too large for the built-in reader. Inspect it in the worker instead.",
  RETAINED_PREVIEW_UNAVAILABLE:
    "The preview could not be prepared. Check the source and preview workers in Agents, then try again.",
  RETENTION_METADATA_UNAVAILABLE:
    "The preview may have started, but its details could not be saved. Check Agents before creating another preview.",
  INVALID_SERVICE_RESPONSE:
    "Harbormaster could not verify the preview's status. Refresh and check the preview worker before trying again.",
  PREVIEW_RELEASE_NOT_CONFIRMED:
    "Harbormaster could not confirm that preview access has ended. Refresh its status, revoke access if it is still active, then release the environment again.",
  WORK_DEPENDENCIES_PENDING:
    "Open Dependencies in Overview to check which decision or local integration is still required.",
  REVIEW_FEEDBACK_REQUIRED:
    "Describe what needs to change before sending this review.",
  WORK_PROFILE_BUSY: "Wait for the agent to finish before switching profiles.",
  WORK_STATE_CONFLICT:
    "This work changed since you opened it. Reopen the conversation or review to inspect the latest result before trying again.",
  WORKSPACE_UNAVAILABLE:
    "The worker is unavailable. Open Agents to check its status and start it if needed, then try again.",
  INSTRUCTION_UNAVAILABLE:
    "The original instructions could not be loaded. Check that the worker is running and the instruction file still exists.",
  ARTIFACT_UNAVAILABLE:
    "This output could not be loaded. Check the worker's status and try again. If it was not retained, inspect the original work conversation.",
  OUTPUT_NOT_RETAINED:
    "This output was not saved with the run. Open the conversation to inspect available files or ask the agent to generate it again.",
  TASK_CHANGES_UNAVAILABLE:
    "The worker could not load the file changes for this attempt.",
  PRIVATE_PUBLICATION_FAILED:
    "The instructions could not be saved to the worker. Check its status before trying again.",
  PRIVATE_PUBLICATION_UNCONFIRMED:
    "Harbormaster could not confirm that the instructions were saved. Check the conversation's current state before submitting again.",
  CONVERSATION_CONTEXT_UNAVAILABLE:
    "Harbormaster could not save the previous run’s context, so it did not start a follow-up. Check that the worker is running, then retry your message.",
  SPECIFICATION_ACCEPTANCE_FAILED:
    "The worker could not accept these instructions. Check that its runtime version matches the server, then retry this task.",
  SPECIFICATION_DIGEST_MISMATCH:
    "The instruction file changed after this work was created. Review the current file and submit a new work request with the intended instructions.",
  NETWORK_UNAVAILABLE:
    "Harbormaster could not reach the server. Check your connection and try again. If you submitted a change, check its current state before resubmitting.",
  REQUEST_TIMEOUT:
    "The server took too long to respond. Check the current state before trying again; your request may still have completed.",
  SESSION_REQUIRED:
    "Your session is unavailable or has expired. Reopen Harbormaster through your signed-in operator session, then try again.",
  SERVICE_UNAVAILABLE:
    "The service is temporarily unavailable. Try again shortly. If this continues, ask your administrator to check Platform → Platform services.",
  RATE_LIMITED: "Too many requests were sent. Wait a moment, then try again.",
  BOARD_REVISION_CONFLICT:
    "This task changed in another session. Overview has refreshed; review the latest details before retrying your change.",
  BOARD_SYNC_CONFLICT:
    "The repository issue changed since the last sync. Your edits have been kept. Open issue details to resolve the conflict.",
  BOARD_SYNC_LOCAL_CHANGES:
    "This issue has unsynced local edits. Sync them first, or choose Use repository version in issue details to discard them.",
  FORGE_CONNECTION_REMOVED:
    "The repository connection was removed. Reconnect the repository before syncing this issue.",
  FORGE_ACCOUNT_INVALID:
    "Check the account name, provider, HTTPS server address and access token.",
  FORGE_ACCOUNT_CONFLICT:
    "This account name is already in use or its settings changed. Refresh the accounts and retry; use a new name for a different server.",
  FORGE_CREDENTIAL_UNAVAILABLE:
    "The saved token could not be decrypted. Update the account token and retry.",
  STORAGE_UNAVAILABLE:
    "The server could not access its saved data. Try again shortly. If this continues, share the support details with your administrator so they can check the database.",
  FORGE_HOST_REQUIRED:
    "This provider account is unavailable. Ask the operator to check the server configuration.",
  FORGE_CONFIG_UNAVAILABLE:
    "The control plane cannot read its repository account configuration.",
  FORGE_CONFIG_INVALID:
    "The repository account configuration is invalid. Check the provider, HTTPS API URL and token.",
  FORGE_UNAVAILABLE:
    "The repository provider could not be reached. Check its address, network access and TLS certificate.",
  FORGE_HTTP_401:
    "The provider rejected this account credential. Rotate its token and retry.",
  FORGE_HTTP_403:
    "The provider denied access. Check token permissions and provider rate limits.",
  FORGE_HTTP_404:
    "The repository or ticket was not found, or this account cannot access it.",
  FORGE_HTTP_429: "The provider rate limit was reached. Wait before retrying.",
  FORGE_HTTP_302:
    "The provider redirected this request. Configure its canonical API address.",
  INVALID_REPOSITORY:
    "Enter owner/repository for GitHub or group/project for GitLab. Nested GitLab groups are supported.",
  DESKTOP_NOT_INSTALLED:
    "Desktop support is not installed in this worker image. Install the updated runtime before starting a desktop.",
  REPOSITORY_CLONE_REQUIRES_WORKER:
    "Start a project worker with access to the clone URL to initialize this repository.",
  REPOSITORY_CLONE_FAILED:
    "Could not clone a project repository. Check the HTTPS URL and the worker’s allowed destinations.",
  REPOSITORY_VIEW_UNAVAILABLE:
    "Could not open this repository. Check that the worker has the project volume and can access its clone URL.",
  WORKTREE_DISCARD_UNAVAILABLE:
    "The worktree could not be discarded safely. Check for a Git operation in progress or a file conflict, then reopen the discard preview.",
  WORKTREE_APPROVAL_REQUIRED:
    "This candidate needs approval before the controller can integrate it. Open Review and refresh the changes.",
  WORKTREE_REVIEW_BLOCKED:
    "Resolve every blocking comment in Discussion before approving or integrating.",
  WORKTREE_EDIT_UNCHANGED:
    "Make a change to the file before returning it for review.",
  WORKTREE_REVIEWER_INACTIVE:
    "The reviewer is no longer a project member. Ask a project administrator to assign a new reviewer.",
  WORKTREE_STAGED_CHANGES:
    "A staged version differs from the working file. Commit the staged changes or reconcile the two versions, then refresh Review.",
  WORKTREE_RUN_ACTIVE:
    "Stop the current run or wait for it to finish before changing this checkout.",
  WORKTREE_EDIT_UNAVAILABLE:
    "This task file cannot be changed. Check the path and refresh the file list.",
  WORKTREE_REVIEW_CHANGED:
    "These changes or the Main checkout have moved. Refresh the review before continuing.",
  WORKTREE_MERGE_CONFLICT:
    "The thread and Main have conflicting edits. Resolve the conflicts in the thread worktree, then refresh the review.",
  WORKTREE_MAIN_DIRTY:
    "Main has local changes that prevent this merge. Save them in the Main checkout and refresh the review.",
  WORKTREE_REVIEW_UNAVAILABLE:
    "Git could not prepare this review. Check the thread branch and finish any Git operation in progress.",
  REMOTE_CHECK_REQUIRES_WORKER:
    "A project worker with access to the remote is required to check its current branch.",
  REMOTE_CHECK_FAILED:
    "Could not read the remote branch. Check the origin URL, branch name, and worker network access.",
  WORKTREE_UNAVAILABLE:
    "The task checkout is unavailable. Use a worker with this project’s checkout volume attached.",
  WORKSPACE_FILES_UNAVAILABLE: "Could not load files from this worker.",
  REPORT_CHANGED:
    "This report changed on the worker. Reopen it and apply your edits to the latest version.",
  REPORT_SAVE_FAILED: "Could not save the report on this worker.",
  INVALID_REPORT: "Use a Markdown report of up to 256 KiB.",
  WORKSPACE_FILE_TOO_LARGE:
    "The file exceeds the checkout reader’s size limit. Current readers support files up to 16 MiB.",
  APPLICATION_PORT_UNAVAILABLE:
    "The detected server is no longer listening. Start it again in the worker, then retry detection.",
  APPLICATION_PORT_BUSY:
    "An application already uses this port. Use its detected preview or choose a different port.",
  APPLICATION_LIMIT:
    "Four preview sessions are already active. Disconnect or stop one before opening another.",
  RESOURCE_LIMIT_UNAVAILABLE:
    "This worker requires resources unavailable in the current runtime template. Check the deployment configuration.",
  HISTORY_UNAVAILABLE:
    "Recorded activity is unavailable. Try again. If this continues, check the worker’s status under Agents and share the support details with your administrator.",
  HANDOFF_HISTORY_UNAVAILABLE:
    "The latest request is missing from the central cache. Bring the original worker online to sync its history before moving the conversation.",
  RESULT_UNAVAILABLE:
    "The task’s final response could not be loaded. Check its recorded activity in the conversation and try again. If it remains unavailable, share the support details with your administrator.",
  HISTORY_WORKSPACE_STOPPED:
    "No cached history is available for this worker. Start the worker to load its saved history.",
  OPEN_NETWORK_FORBIDDEN_IN_SANDBOX:
    "Fully open networking is unavailable in this sandbox. Choose Blocked or an approved allowlist in worker settings.",
  SETUP_UNAVAILABLE:
    "Setup is unavailable on this worker. Ask an operator to update the worker image and runtime.",
  SETUP_BUSY: "This worker is preparing another setup change.",
  SETUP_REVIEW_PENDING:
    "Apply or discard the pending changes before starting another setup.",
  SETUP_UNSUPPORTED_CONFIG:
    "Setup supports standard mise tool declarations and skills locked to an exact GitHub commit.",
  SETUP_CHECKOUT_CHANGED:
    "The checkout changed after review. Prepare the change again.",
  SETUP_SKILL_CONFLICT:
    "This skill already exists or has local changes. Check the skill files before continuing.",
  SETUP_NETWORK_BLOCKED:
    "The worker’s connection policy blocked the download. Check the allowed destinations in Connection settings.",
  SETUP_DOWNLOAD_FAILED:
    "Could not prepare the download. Check the worker’s connection settings and confirm the version or repository is available.",
  SETUP_STORAGE_FAILED:
    "The worker couldn’t save the setup change. Check available disk space and try again.",
  SETUP_INTERRUPTED: "Setup preparation was interrupted. Try the change again.",
  WORKER_UPDATE_REQUIRED:
    "Open the worker and select Update worker to start it on the available image.",
  WORKER_UPDATE_UNAVAILABLE: "This worker does not support image updates.",
  UNSUPPORTED_AGENT_KIND:
    "This agent type is unavailable. Choose a supported worker.",
  AGENT_PROTOCOL_UNAVAILABLE:
    "Choose a worker with the requested provider. T3 requires the full worker image.",
  WORKSPACE_BUSY:
    "This worker has active work or terminal processes. Wait for them to finish before retrying, or choose another worker if available.",
  WORKER_SELECTION_REQUIRED:
    "Choose an existing worker or create one before starting this task.",
  WORKSPACE_UNSCHEDULABLE:
    "Kubernetes cannot schedule this worker. Free capacity by stopping an idle worker, or ask your platform administrator to check the cluster.",
  NOT_READY: "The worker is still starting. Check its state and retry shortly.",
  QUOTA_EXCEEDED:
    "A resource quota is full. Check the available capacity or contact an administrator.",
  PROJECT_NAMESPACE_UNAVAILABLE:
    "The deployment namespace could not be prepared. Retry the operation to complete setup.",
  DEFAULT_PROJECT_DELETE_UNSUPPORTED:
    "The default project owns the shared worker in this deployment.",
  SHARED_WORKSPACE_ONLY:
    "This environment uses one shared worker. Open the existing worker; creating, branching or deleting workers is disabled.",
  PROJECT_MISMATCH:
    "This action does not match the selected project. Reopen the intended project and check the worker selection before trying again.",
  CROSS_PROJECT_DENIED: "Content cannot be transferred between projects.",
  CROSS_PROJECT_TRANSFER_DENIED:
    "Content cannot be transferred between projects.",
  DESTINATION_EXISTS:
    "The destination file already exists. Choose a new destination path.",
  WORKSPACES_NOT_READY: "Start both workers before copying a file.",
  FILE_UNAVAILABLE:
    "The source file is unavailable or exceeds the file-size limit.",
  FILE_HANDOFF_FAILED:
    "The file could not be copied. Check both workers and the destination path.",
  GIT_BRANCH_CHANGED: "The branch moved. Select Browse branch to reload.",
  GIT_EMPTY_REPOSITORY: "This repository has no commits yet.",
  GIT_PATH_NOT_FOUND: "This path is unavailable in the selected commit.",
  PROJECT_FILE_STORAGE_UNAVAILABLE:
    "Project file storage is unavailable. Try again shortly.",
  PROJECT_FILE_CONFLICT:
    "The project file or folder already exists or changed. Refresh before replacing it.",
  OPEN_WORKER_TRANSFER_DENIED:
    "Choose a worker with restricted network access for this handoff.",
  PROJECT_FILE_QUOTA: "This project has reached its saved file limit.",
  WORKSPACE_NOT_IDLE:
    "Wait for the worker to be ready and idle, then try again.",
  INVALID_PROJECT_FILE:
    "Use a relative project-file path. Credential and Git metadata paths cannot be shared.",
  PAIRING_UNAVAILABLE:
    "T3 could not issue a pairing link. Check worker readiness and retry.",
  CONSOLE_UPGRADE_REQUIRED:
    "This worker uses the task-only runtime. Create a new T3 worker to use the browser.",
  CONSOLE_UNAVAILABLE:
    "The worker connection is unavailable. Refresh its state and retry.",
  CONNECTION_PROFILE_IN_USE:
    "This profile is still used by a worker. Choose another profile in those settings before deleting it.",
  PROFILE_REVISION_CONFLICT:
    "This profile changed in another window. Refresh the list and reopen it before trying again.",
  INVALID_CONNECTION_PROFILE:
    "Check that the selected profiles are available and can be combined.",
  STOP_WORKSPACE_FIRST:
    "The worker must stop before this action can finish. Finish active work and close terminals first, then stop the worker in Agents and try again.",
  WORKSPACE_CHANGED:
    "A worker changed while this action was running. Refresh Agents and check its current state before trying again.",
  NETWORK_POLICY_UNAVAILABLE:
    "This runtime cannot apply the requested network policy.",
  RUNTIME_CAPABILITIES_INCOMPATIBLE:
    "The runtime controller uses an incompatible capability format. Update the host controller to match the control plane, then check again.",
  PROVIDER_INSTALL_FAILED:
    "The worker could not prepare its agent. Retry the start. If it keeps failing, check the Docker host’s access to registry.npmjs.org and its free disk space.",
  DOCKER_ADDRESS_POOL_EXHAUSTED:
    "Docker has no free bridge subnets for a new worker. Ask an operator to free unused Docker networks or expand the address pools, then retry.",
  RUNTIME_UNAVAILABLE:
    "The runtime could not complete this request. Use the worker startup check or check Platform services before retrying.",
  SUBSCRIPTION_LIMIT_REACHED:
    "You have reached the limit of 50 saved subscriptions. Delete an unused account before adding another.",
  SUBSCRIPTION_INVALID:
    "Check the login file, API key, or proxy origin for the selected provider.",
  SUBSCRIPTION_IN_USE:
    "Another user has a subscription loaded for this provider in this worker. Its owner must unload it before you can load yours.",
  SUBSCRIPTION_NOT_CONFIGURED:
    "This deployment cannot load saved subscriptions yet. Ask an administrator to enable personal subscriptions on the inference gateway and control plane.",
  MODEL_NOT_ALLOWED:
    "This account cannot use the selected model. Refresh the model list and choose an available model.",
  PROVIDER_REFRESH_UNAVAILABLE:
    "The provider could not renew this login. Retry in 30 seconds.",
  PROXY_NOT_CONFIGURED:
    "The inference gateway has not approved this proxy origin for the selected provider.",
  PERSONAL_WORKER_REQUIRED:
    "Use your Project Agent or create a private worker to use a personal subscription.",
  PROVIDER_LOGIN_REQUIRED:
    "Choose a valid default subscription for this provider in Connections. If the login expired, replace it and retry.",
  AGENT_SELECTION_REQUIRED:
    "Choose a model in the message composer before sending. If the model list is empty, check Worker settings → Subscriptions.",
  INFERENCE_REJECTED:
    "The inference gateway rejected this run. Check that the worker has a loaded subscription and that you selected an agent and model before retrying.",
  PROVIDER_NOT_CONFIGURED:
    "Codex or the selected provider is not configured for this worker. Ask an administrator to configure its model and subscription connection before retrying. Worker readiness only confirms that compute is running.",
  AGENT_EXECUTABLE_UNAVAILABLE:
    "The native agent could not start. Ask an administrator to check the worker image and installed provider executable.",
  EXECUTION_TIMEOUT:
    "The agent reached its 10-minute time limit. Review the changes so far and send a smaller follow-up task.",
  EXECUTION_INTERRUPTED:
    "The run was interrupted. Check worker activity and review the changes so far before retrying.",
  WORKER_OUT_OF_MEMORY:
    "The agent was killed while the worker was out of memory. Try a single build job, close unused previews or use a worker with more memory.",
  AGENT_KILLED:
    "The agent process was killed. Check worker activity and host logs before retrying.",
  NATIVE_AGENT_FAILED:
    "The native agent stopped before completing this task. Check worker activity for errors before retrying.",
  INVALID_AGENT_RESPONSE:
    "The native agent returned an unreadable result. Check this worker’s activity logs before retrying.",
  CREDENTIAL_UNAVAILABLE:
    "The service could not read or use a saved credential. Ask an administrator to check the credential encryption configuration.",
  IDEMPOTENCY_CONFLICT:
    "A previous request used this key with different settings. Change the form and submit a new request.",
  NOT_FOUND_OR_FORBIDDEN:
    "This resource is unavailable in the selected project.",
  FORBIDDEN: "This action is not permitted for the selected project.",
  TERMINAL_UNAVAILABLE:
    "The terminal is unavailable. Update the worker runtime and controller, then restart the worker.",
  TERMINAL_EXPIRED:
    "This terminal session has ended. Open a new shell to reconnect.",
  TERMINAL_LIMIT:
    "This worker already has four terminal sessions. Close one before opening another.",
  INVALID_REQUEST: "Check the form fields and try again.",
};

export class APIError extends Error {
  constructor(
    public code: string,
    public status: number,
  ) {
    super(
      messages[code] ||
        (status === 401
          ? messages.SESSION_REQUIRED
          : status === 403
            ? messages.FORBIDDEN
            : status === 429
              ? messages.RATE_LIMITED
              : status >= 500
                ? messages.SERVICE_UNAVAILABLE
                : "The request could not finish. Check the current state before trying again. If this continues, share the support details with your administrator."),
    );
  }
}

export async function request<T>(
  path: string,
  body?: unknown,
  signal?: AbortSignal,
  timeoutMs = body === undefined ? 15000 : 45000,
): Promise<T> {
  return send<T>(
    path,
    body === undefined
      ? { method: "GET" }
      : {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Workbench-Request": "1",
          },
          body: JSON.stringify(body),
        },
    timeoutMs,
    signal,
  );
}

export function uploadFile<T>(path: string, file: File, signal: AbortSignal) {
  return send<T>(
    path,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "X-Workbench-Request": "1",
      },
      body: file,
    },
    600_000,
    signal,
  );
}

async function send<T>(
  path: string,
  init: RequestInit,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<T> {
  const timeout = AbortSignal.timeout(timeoutMs);
  let response: Response;
  try {
    response = await fetch("/ui-api" + path, {
      ...init,
      cache: "no-store",
      redirect: "error",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new APIError(
      timeout.aborted ? "REQUEST_TIMEOUT" : "NETWORK_UNAVAILABLE",
      0,
    );
  }
  let value: unknown;
  try {
    value = await response.json();
  } catch {
    throw new APIError("UNAVAILABLE", response.status);
  }
  if (
    response.status === 401 &&
    (value as { code?: string })?.code === "AUTH_REQUIRED" &&
    typeof window !== "undefined"
  ) {
    window.dispatchEvent(new Event("workbench:auth-required"));
  }
  if (!response.ok)
    throw new APIError(
      (value as { code?: string })?.code || "UNAVAILABLE",
      response.status,
    );
  return value as T;
}

// Detect a broken boundary rather than render another project's cached/server data.
export function requireProject<T extends { project_id: string }>(
  items: T[],
  project: string,
): T[] {
  if (items.some((item) => item.project_id !== project))
    throw new APIError("PROJECT_MISMATCH", 403);
  return items;
}

export async function projectList<T extends { project_id: string }>(
  path: string,
  project: string,
  signal?: AbortSignal,
) {
  const value = await request<{ items: T[] }>(
    path + "?project_id=" + encodeURIComponent(project),
    undefined,
    signal,
  );
  return requireProject(value.items, project);
}
