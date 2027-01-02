+++
title = "Plan features and project tasks"
+++

Open your project and select **Overview**. Select **Start building** to [give an agent a request](user-guide.md#start-building) or **New feature** to agree on a brief first.

![The sample project overview with the Create task button and task rows.](../../static/screenshots/overview.png)

## Link a workspace task to a feature

You can use a workspace without a feature or ticket. To link an open software task, open **Workspaces**, select the workspace and choose **Link to feature** beside its name. Choose a feature and task, then select **Link task**. Other threads stay independent.

## Create a feature from a workspace

1. Open **Link to feature** and select **Create a feature from tasks**.
2. Select up to 16 open software tasks you control. A task can belong to one feature. The list explains unavailable tasks, including empty private drafts and tasks with worker-local files. Archived threads start unchecked.
3. Check the outcome, example, and service scope. The draft uses shared task titles, task numbers, and available repository information. Replace the suggested check with a concrete result the tester can verify.
4. Review the brief for private details. Select **Create feature** to share the brief and link all selected tasks together. The feature opens in **Overview**. Running agents keep their instructions. The team can see the linked outputs while your chats and workspace name stay private.

## Plan and test a feature

Start in **Overview** with **New feature**. After you save the first feature, the project opens on **Features**. **Needs me** shows the next decisions you own, **Watching** keeps related work in reach, and **Unclaimed** helps the team find gaps. **Finished** holds verified and abandoned features.

Search by a teammate’s email to find their work. Expand a shared contract or select an overlapping service to see the other features and their owners. When two people edit the same brief, compare the latest version with your draft, choose which conflicting fields to keep and review the combined brief before saving.

1. Write a customer outcome, a concrete example and any exclusions. For example, cancel a paid order, lose the first response, then retry. The customer should receive one refund. Include what would make you stop the rollout.
2. Mark each repository **Edit**, **Test** or **Unchanged**. Give shared contracts the same name across features so colleagues can spot overlapping work. Compare the service map with the latest candidate. Several people can edit one service in independent worktrees. An overlap calls for a conversation and does not lock the repository.
3. Choose an owner and risk. For **Local and reversible** changes, leave **Tester** set to **Owner** to keep testing optional during local review. Choosing a named tester requires a manual test. Shared and critical changes need a tester who is independent of the owner and active task controllers. Agree on failure and recovery checks before starting critical work. Use **Record decision** to capture the team's reasoning.
4. To run an agent now, select **Start building** in the feature. Choose a new or existing workspace, enter your instructions, and select **Build**. The request includes the brief by default. Harbormaster links the task before it starts.
5. Use **Checkout files** to inspect the worktree. As the task controller, open the thread's [**Editor**](user-guide.md#edit-a-task-worktree) to create, edit, or delete files during review. Select the ticket button beside the title to open **Task details**. Read the linked brief to check the scope and copy instructions. A brief edit leaves earlier requests intact. Send new instructions only when you want another run.
6. When the active linked tasks are awaiting review, [review the changes](reviews.md#decide-the-revision) or [test the combined result](#try-the-combined-result).

The feature owner and administrators can use **Start building** in **Draft**, **Building**, and **Changes requested**. Each feature can have up to 16 tasks.

To assign work for later, select **Add task** and choose the controller. Open the planned task to dispatch it. For an existing software task or imported issue, select **Link to feature** or **Start feature from task**.

### Choose where to review and merge

Under **Project settings → General → Review policy**, a project administrator can change how the team approves and merges work. Select **Save policy** to apply the change.

- Leave both boxes clear for local review. The task reviewer approves in Harbormaster and the controller merges into the selected local branches. CI results are informational by default.
- Select **Wait for CI builds to pass** to require passing checks before local approval and integration. This applies to changed repositories with linked pull or merge requests. Tasks without links can proceed as usual.
- Select **Review and merge on GitHub or GitLab** to disable local approval and integration for every task. The provider controls required checks and merging. Link tasks to a feature to record the outcome.

For required CI, publish the changes and keep the linked request open. The source commit, target branch and target commit must match the revision under review. Pending, failed or unavailable checks pause approval and integration. Harbormaster checks again before each decision. It does not import branch protection settings.

Before starting work, open the feature and select **CI & targets** as a project administrator. For each repository, enter an existing local branch such as `release/2.4`. Leave the field blank to follow the shared checkout. New task branches start from the selected target. To change a target, wait for active runs to finish and make the change before integration starts. Existing task branches keep their history. Inspect any inherited commits and review the new target.

To connect an existing pull request or merge request, ask an operator to grant the project access to the [repository connection](repository-connections.md). The feature owner can select **Link review**, choose the connection and enter the request number. A project administrator must confirm the links in **CI & targets** for required CI or provider merges. When CI is required, only an administrator can change confirmed links.

[Publish the task branch](reviews.md#publish-a-task-branch) and open or retarget the request in your usual Git workflow. Use **Refresh linked reviews** to check the source commit, target and CI results. You can commit, push and inspect the diff while checks are pending, missing or failing. The remote decides whether to accept a push or allow a merge.

### Try the combined result

With **Local review**, a **Local and reversible** feature in **Building** with no named tester can [proceed to review and integration](#integrate-and-verify) without a manual test. Once the owner requests a test, the tester must confirm the current candidate before local approval and integration. The same requirement applies to features with a named tester and to shared and critical changes.

To start a test, the owner opens the feature and selects **Ready to test**. Include the fixture, reset command, steps and expected outcome. Optionally add an HTTPS link to an existing test environment or CI run. Use synthetic data and leave credentials out of shared notes.

The feature shows its acceptance example and **Service versions**. Harbormaster combines proposed trees with each selected target in temporary Git storage. A conflict stops preparation before any branch changes. A change outside the declared edit scope prevents acceptance until the owner revises the brief or removes that change and prepares a new candidate.

Use **Download test source** for a ZIP of the combined reviewable files. The export is limited to 16 MiB and supports regular files. It excludes private paths and Git metadata. A repository with symlinks or submodules may need a separate test environment. Confirm the environment uses the displayed Git tree IDs, then run the example and at least one case the author might have missed. The environment, fixture reset and testing are provided by your team. Harbormaster records the instructions and human observations.

If CI already deployed the candidate, a project administrator can select **Attach a test build** during testing. Fill the template with the app URL, a future UTC expiry, and each deployed image digest from CI. Check every Git tree ID against the deployment. Include an optional URL for each service you want to test. Use HTTPS links without credentials, query strings, or fragments.

Select **Try app** or a service's **Test** button. Harbormaster checks the current candidate and expiry each time. **Deployment details** shows the administrator's record. Your team runs the environment and verifies the running containers. If the build expires before acceptance or you need to replace it, prepare a new candidate.

The tester selects **Record test result**, describes the actual result and chooses **Request changes** or **Confirm behavior**. The wait time starts when the owner requests testing. A failed test puts the feedback in **Needs me** for the owner and the controllers of tasks awaiting review. [Choose how to respond](reviews.md#respond-to-feedback). After a fix, select **Prepare new candidate**. The original instructions and failure remain available. Compare the services that changed before replaying the example.

**Retest needed** means the tested version no longer matches the combined changes. Check which target branches moved and prepare a new candidate. For a **Merge conflict**, inspect the affected files with the task controllers first. **Check unavailable** means the project could not verify the candidate. The dashboard retries automatically. A previous passing result stays in history.

### Integrate and verify

Follow the project's review policy after [inspecting the changes](reviews.md#decide-the-revision).

- **Local review**. The reviewer approves each revision. The controller integrates it into the displayed local branch. Review each remaining task against its current target. If a feature test was required, a sibling task's merge can preserve the result when the combined trees and remaining inputs still match. Once every linked task has an integration record for its latest attempt, the owner can select **Confirm integration**, including for features that skipped testing.
- **Review and merge on GitHub or GitLab**. [Test the combined result](#try-the-combined-result) so Harbormaster has an accepted candidate to compare with the merged code. Complete the reviews and merges on the provider. Fetch the merge commits into the project repositories without moving the local target branches. Select **Record provider merges**, describe the rollout and rollback plan, and select **Verify provider merges**. Harbormaster compares each merged Git tree with the accepted candidate before it closes the linked tasks together. If a tree differs, inspect the changes and retest. Local branches stay unchanged. Update them before starting follow-up work.

Use **Record release** for the actual deployment reference and service versions. Check the real result and select **Verify release** with the observations. These steps record what happened. They do not deploy services or collect production metrics.

If a problem appears, **Reopen feature** with your findings and add follow-up work. **Abandon feature** preserves the history and files. Stop active runs separately. To remove discarded work from a feature, unlink the closed task.

## Find a task

Select **Tasks** when the feature list is open.

| To see | Select |
| --- | --- |
| Tasks you own or reviews assigned to you | **For me** |
| Tasks waiting for attention or blocked by other tasks | **Needs attention** |
| How tasks depend on one another | An activity pill to open **Dependencies**, or **Activity** in the toolbar for the project graph |
| Tasks hidden from the active list | **Archive** |

## Create and dispatch a task

1. Select **Create task**. Enter a title and description, then choose a work profile. Save the task.
2. Open the task to set its priority, assignee, or dependencies.
3. Select **Start work** when the task is ready and your account can control the agent. Unassigned tasks use the Project Agent. To choose another worker or model, open **Advanced options**. Confirm **Start work** to open the conversation and follow execution.

A planned task stays idle until dispatched. The team can read the task description. For software work, the controller sends private instructions in **Chat** to change the next run.

To follow a teammate's task, open it in **Overview**. Use **Outputs** to inspect shared files and **Review** to discuss changes. Your [Conversations list](user-guide.md#find-a-conversation) contains your own threads. [Passing control](reviews.md#hand-a-task-to-another-controller) preserves the task and its project worktree. The new controller starts a fresh conversation.

### Choose what each dependency requires

- **Related** keeps a reference without blocking work.
- **Needs decision** waits for approval or completion before starting and checks again before integration.
- **Needs integration** allows work against a stub. The prerequisite must reach local Main before its dependent task can integrate.

Discarding a task or closing the source issue does not satisfy a required dependency. Review the plan with the owner before replacing or removing the dependency.

## Update task status or archive a task

Before the first run, open the task and change **Planning status**. After a run exists, the task status follows its execution and review. To continue completed work, open its conversation and send a new request.

Use the task's archive action to hide it from the active list. Archiving leaves current execution and the provider issue state alone. Restore the task from the archive when it needs to appear in the active list again.

## Import and sync repository issues

1. Ask the platform operator to [connect the repository](repository-connections.md). In **Overview**, select **Import** and choose the issues.
2. Open an imported task and edit its title, description, or status. The import creates a local task and records its source. Import retries reuse that link.
3. Use **Push changes** to write changes, or **Refresh from repository** to read the current upstream values. The local Done status maps to a closed issue. Other active statuses map to open.

If both sides change since the last sync, the platform keeps your local edits and reports a conflict. Select **Use repository version** only when you want to discard the local title, description, and status changes. Refreshing an approved or closed task preserves its local review outcome.

Remote writes require platform operator authority. Project-scoped clients can use `board_list`, `board_create`, and `board_update` to manage local planning records. Read the latest revision before a `board_update` retry after a conflict.
