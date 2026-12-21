# Human control of feature delivery in Harbormaster

**Proposal for an eight-developer pilot** · Reviewed 19 December 2026 against the working tree at `96d69e1`, including local edits.

Give each feature a named developer who can explain the outcome, change the design, write code and decide when the result deserves another person's time. Open the project on the decisions people need to make. Keep agent runs, tasks and diffs available underneath each feature.

**Fix the order of review and integration first.** Today a controller can merge changes into local Main while a separate required reviewer is still considering them. That reviewer can request changes, but can formally approve only once the pending changes have been merged. Adding more reviewers to this sequence would make it slower without giving them control over integration.

[Try the interactive proposal](feature-review.html). Open the file in a browser, replay the timeout, record what happened and request changes. Simulate Maya's fix and retest. The example uses invented services and local demo state. It never contacts a worker.

## Who gets interrupted?

Today [a successful run enters review](../../internal/orchestration/work_dispatch.go#L126). For a feature with several attempts, the most useful change is to let the owner decide when the team sees a request. Keep the run status for diagnostics. Use a separate human action for the handoff.

| Event | Who sees it | What they can do |
| --- | --- | --- |
| The agent finishes a run | The controller | Try it, edit it, ask a question, discard it or propose it for review. |
| A proposed change touches a shared contract | The affected owners | Agree on compatibility, change scope or defer part of the work. |
| The owner selects **Ready to test** | The person named on the example | Run it, add an unexpected case, record a blocker or confirm the observation. |
| A reviewer requests a change | The owner | Reproduce, discuss, fix by hand, delegate or stop. Nothing runs automatically. |
| A revised candidate is ready | The original reviewer | See what changed and replay the failing example. |
| The decisions and checks are complete | The person responsible for integration | Inspect the target, integrate or hold. |

For example, if Maya runs an agent six times while exploring one change, Sam should receive one request about the refund behavior. Sam can follow the work earlier if he wants. A failed retest returns to Maya with the same example and its history.

## What a day could look like

Assume one project with four repositories, one per service. These names illustrate the workflow. Four people can own separate outcomes even when all four need to change one service.

| Feature | Owner | Next human contribution | Decision or experiment |
| --- | --- | --- | --- |
| Cancel an order | Maya | Sam, who knows Billing | Lose the first response. Can the customer get two refunds? |
| Split a shipment | Jo | Lena, who maintains the Orders contract | Can old consumers still read an order with a partial shipment? |
| Retry a payment | Ali | Priya, who knows failure recovery | Write a failing test for a late success followed by a retry. |
| Resend a receipt | Eva | Noah, who knows the customer journey | Change the account email and check who receives the receipt. |

These are temporary responsibilities. Sam can implement the retry test, Lena can edit the event schema, and Maya can write the refund logic herself. Nobody spends the week clearing other people's generated diffs. For local reversible changes, a single owner can do the work and verify it. Invite a colleague where independent judgement matters.

1. **Choose the outcome.** At replenishment, pick the next customer problems by value, uncertainty and capacity to test them. Start the pilot with four active features. Keep ideas as drafts. Agree on what to exclude and what would cause the team to stop.
2. **Write a counterexample before generation.** Maya writes "A paid, unshipped £30 order is cancelled twice after a timeout. Return stock once, refund £30 once and send one email." Sam adds "What if dispatch wins the race?" They decide that a dispatched order needs the returns flow. A human can commit the failing test first.
3. **Resolve the shared decision early.** Jo also needs Orders. The owners compare two event designs in Design room. Lena records why the existing status stays readable, which consumers must tolerate a new event and when the old field can be removed. Both features link to that decision. Independent work continues.
4. **Choose how to build.** Maya can open the feature checkout, delegate a bounded change, or ask for options. She edits the proposed scope and tests before dispatch. A new dependency, unexpected service edit or changed public contract returns to her for a decision. Stop, narrow scope, take over and abandon remain available.
5. **Try to break it.** Sam opens the candidate, a frozen combination of the proposed changes and the services they run against. He sees his example before the agent's explanation. The happy path passes. Replaying the timeout produces two refunds. He records the trace and requests a fix without starting another run. Maya chooses how to respond.
6. **Review the difference.** Sam returns directly to the failed example on the next candidate. Only Billing changed. He checks the deduplication key in code, runs the failure case again and records the observed amount. If still uncertain, he can keep the feature on hold. After two unsuccessful attempts at the same example, prompt the pair to reproduce it together or change the design.
7. **Integrate and observe.** Maya checks the rollout order and rollback plan. After integration, she links the actual release and checks refund counts against cancellation IDs. If duplicates appear, she disables the change and opens the same feature with the observations. A local merge alone provides no production evidence.

When four developers work on **one** feature, keep one brief and one integrated test. Give separate work items and checkouts to the people changing Orders, Billing and the consumer tests. The fourth developer can build the failure fixture and assemble the candidate. Each active work item has one controller at a time. Do not have four agents writing to the same checkout.

## Review of today's interface

The current product already has much of the machinery. Keep its shared design tools, immutable run instructions, personal agents, worktrees, dependency graph, inline review, preview markup and explicit issue sync. The biggest gaps occur when a person moves between them.

| Where | Current experience and consequence | Proposed change |
| --- | --- | --- |
| [Projects](../../dashboard/src/features/projects/projects.tsx#L36) and [invitations](../../dashboard/src/features/projects/members.tsx#L128) | The sample opens Overview. Ordinary project links open Workspace. Invitations appear on sign-in, one address at a time, without email. | Open team projects on Overview. Show accepted invitations, missing access and a copyable onboarding link. Keep direct thread links and a quick personal thread action. |
| [Project files](../content/docs/user-guide.md#browse-project-repositories) and [Connections](../content/docs/repository-connections.md) | Local checkouts, remote comparisons and operator-managed issue connections do different jobs. Importing an issue says little about which services will change. | Show four service rows with checkout, remote state and last check, contract, test command, owner and backup. Flag missing access separately for clone, issue sync and publication. |
| [Design room](../../dashboard/tests/design-room.spec.ts#L754) and [wiki](../content/docs/user-guide.md#project-documentation) | The team can fork discussions, edit diagrams and publish a plan. Older proposals still link to tasks. A new design lacks a direct path to a feature that preserves a decision version. | Add **Start feature from this section** and **Link existing feature**. Pin the selected text and diagram versions. Show newer decisions alongside the version used, with a human choice to adopt them. |
| [Overview](../../dashboard/src/features/delivery/issue-board.tsx#L208) and [For me](../../dashboard/src/features/delivery/team-state.ts#L48) | Priority, assignee and activity dominate the table. For me mixes ownership, control and pending assigned reviews. A reviewer can lose sight of work after requesting changes. Search knows the source issue repository. | Show feature, owner, planned and changed services, next action, person and time waiting. Keep the task list as a drill-down. Add **Needs me**, **Watching** and **Unclaimed** filters. Return requested changes to Watching until a retest is ready. |
| [Planning](../../internal/api/board_start.go#L174) and [Task settings](../../dashboard/src/features/work/responsibility.tsx#L106) | Assignee and controller can differ. Starting unclaimed work assigns control. Review responsibility is behind a gear. Editing the plan after dispatch leaves the original instruction intact. | Show who owns the outcome, directs the current run and owes a decision. Display "Run used brief 2 · brief 3 has edits". Compare and explicitly send selected changes. Keep handoff history and warn about processes that stay on the old worker. |
| [Dependencies](../../dashboard/src/features/delivery/task-dependencies.tsx#L84) | Adding a link writes IDs. The editor has no per-link blocking choice. The server's optional required check accepts a closed issue, even if the prerequisite was discarded. | Label each link **Related**, **Needs decision** or **Needs integration**. Let a developer build against a stub while blocking integration. A dropped prerequisite asks its dependants to replan. |
| [Workspace](../../dashboard/src/features/work/thread-panel.tsx#L205) and [new thread](../../dashboard/src/features/work/work-conversation.tsx#L398) | At 1440 × 900 the open conversation uses a compact rail. Multiple software threads share the same type icon. Software is labelled Web Development. Setup can precede the goal. | Pin the feature name, service, branch, controller and stop action. Offer a named switcher. Ask for the goal first. Call the profile **Software** and put model and worker choices under advanced settings. |
| [Review navigation](../../dashboard/src/features/delivery/issue-board.tsx#L555) | **Review** and **View review** set `view=workspace`. The [thread](../../dashboard/src/features/work/work-thread.tsx#L203) opens the diff only for `view=review`. The four-member test checks the link label but never follows it. | Route a worktree review directly to Review. Route saved outputs to the appropriate artifact. Preserve filters, scroll and focus on return. Add a test that clicks the link and checks the destination. |
| [Preview](../../dashboard/src/features/work/work-preview.tsx#L92) and [markup](../../dashboard/src/features/work/work-thread.tsx#L1639) | The web view can select the first active worker app. Refreshing on completion does not prove its version. [Personal worker visibility](../../internal/store/store.go#L99) restricts teammates. Markup requires controller access. | Keep live Preview for development. Give testers a separate candidate environment with service versions, resettable data, logs, annotation and observed results. Never share the author's personal session. |
| [Handoff](../../dashboard/src/features/work/review-brief.tsx#L32) and [discussion](../content/docs/reviews.md) | Review starts with files and viewed counts. Handoff matching detects mentioned paths. Open comments inform the reviewer without blocking approval. Viewed state resets across refreshes or changed review versions. | Start with behavior, untested cases and risks. Let people mark an explicit blocker. Keep general discussion advisory. Offer **Changed since my review**, including changed tests and unexpected paths. Retain full diffs, keyboard line selection and earlier comments. |
| [Finish review](../../dashboard/src/features/work/thread-review.tsx#L824) and [Main](../../internal/workspace/approve_thread.go#L146) | Approval can commit, merge and complete in one action. With a separate reviewer the order reverses. Multi-repo writes run sequentially after preflight. A late failure can leave a partial merge. | Separate the human decision, integration and release. Show the target and exact repositories before writing. Retain a per-repository result and a recovery action. Distinguish **Accepted**, **Integrated locally**, **Released**, **Verified** and **Abandoned**. |

Keep the project sidebar short. Overview holds the action list and service map. A feature opens its brief, decisions, work, tests and review under one URL with deep links. Design room and Project files keep their existing project-wide views. Keep Datasets, research outputs, historical private threads and operator controls available without requiring a feature.

On phones, stack services under each feature and put the next action above the diff. Use text for overlap and stale results, keep keyboard focus on return, and announce updates without moving a row under the pointer. Show "Unable to refresh" with the last check time when data is stale. Never turn missing data into an empty queue or a passed check.

## How much review does a change need?

Use a project policy with examples, agreed by the eight developers. The owner proposes the risk when shaping the work. Recheck it against changed paths, contracts, data access and rollout impact. A human can raise the risk at any point. Unknown scope goes to a person for classification.

| Change | Human responsibility | Evidence before integration |
| --- | --- | --- |
| Local, reversible, no shared behavior change | The owner may accept after checking the result. Sample these changes together each week. | A reproducible example or inspection, relevant checks and a way to revert. |
| Shared behavior or service contract | A developer familiar with the affected consumer challenges the design early and decides the specific compatibility question on the candidate. | Old and new consumer tests, a failure case and a human observation. Inspect the contract and affected implementation. |
| Money, permissions, destructive migration or difficult rollback | Require an independent specialist for the affected risk. The owner demonstrates recovery. Add another specialist only for a different unresolved risk or an existing policy requirement. | Inspect the critical code and tests directly. Exercise failure and recovery on isolated data. Record rollout order, stop condition and who can disable the change. |

Retain stricter repository rules. A risk decision can cover several implementation tasks. Do not ask a person to repeat it for every agent attempt. If the candidate changes, identify what they must reconsider. Only a signed-in human can accept. An agent can propose examples, surface contradictions or find a suspect line. Its opinion never satisfies the human decision.

Replace a standing status round with the list of blocked decisions. A person can claim an unassigned question, invite a specialist, decline with a reason or name a backup. Group repeat requests by feature and candidate. Notify on a new decision, an unresolved conflict, a failed check or a ready retest. Keep routine agent activity in the thread. If a decision waits a working day, offer a short pairing session and redirect spare capacity to testing. Treat this as a pilot threshold.

## What to build, in order

### 1. Make existing actions trustworthy

Ship the review link fix, visible responsibility, explicit **Start another run** wording and warnings for closed dependencies first. Keep **Discussion** for questions between people. Sending the agent a [verification draft](../../dashboard/src/features/work/work-thread.tsx#L1342) currently calls [continue](../../dashboard/src/features/work/work-thread.tsx#L691), which can [mark the previous revision as changes requested](../../internal/orchestration/work_attempts.go#L130). Give **Ask about this revision** a separate read-only path over saved evidence. Until that exists, show the consequence before sending.

Add a human decision record keyed to the project, work item, attempt and reviewed version. Store the actor, reason, scope and time. Preserve the reviewed diff. Allow the eligible reviewer to accept without write access to Main. Only the controller can request integration under the ordinary project flow. For protected work, [changing a reviewer](../../internal/api/work_responsibility.go#L55) must preserve the independent review requirement.

Enforce eligibility and freshness in the [control plane](../../internal/api/work_files.go#L79) across all merge actions, including recovery and older clients. Keep [agent review](../../dashboard/src/features/delivery/agent-review.tsx#L34) advisory. Preserve [project MCP restrictions](../../internal/mcpserver/server.go#L94). Recheck inside the existing project lock before writes. A writable project volume also needs protection against direct Git writes. Until that boundary is enforced, treat local Main as staging and keep the protected upstream merge authoritative.

Separate [issue closure](../../internal/store/board.go#L48) from [dependency satisfaction](../../internal/api/board_start.go#L20). Preserve advisory links and historical outcomes. Flag ambiguous legacy requirements for confirmation. Never invent an acceptance when migrating. A waiver records the person, affected dependency and reason.

**Exit test.** Two members open the same candidate. The controller cannot integrate a protected change before the reviewer accepts. Asking a question preserves the attempt. A stale decision fails after a new edit. Discarding a prerequisite leaves its consumer blocked. Simulate double submits, handoff, removed membership and direct API calls.

### 2. Put one feature above the existing work

Start with a thin feature record and one linked work item. Allow further links when multiple people need independent branches. Keep the existing board and work IDs. Do not create four tasks because the project has four repositories.

- A draft needs an outcome and an example. Before dispatch, show the owner, exclusions, service scope, contracts, decisions, test cases and risk. Capture the approved brief version with each run.
- Let people create a draft from a design selection, an imported issue or an existing thread. Keep external sync explicit. Existing tasks remain usable alone.
- Populate the map from declared services first. Compare them with actual worktree changes as they appear. Distinguish editing, testing and unexpected changes. Use contract identifiers such as `OrderStatusChanged.v1` to flag overlap even across different files. Same service alone is a hint. An incompatible contract needs an explicit decision.
- Add **Open feature checkout**. [Terminals start in Main](../../internal/workspace/worktrees.go#L171), and [Docker mounts the project volume](../../internal/runtime/docker/docker.go#L306). Display the exact checkout and constrain writes to the selected work. Let a person stop an agent and edit directly. Keep handoffs explicit while runs are active.

**Exit test.** Eight signed-in members find their next action without reading another person's chat. Four people edit separate features in Orders. Two change the same event in different files. Both see the overlap before integration. A fifth feature is visible and can wait for capacity. No one loses a draft or receives duplicate work after refreshing.

### 3. Make the integrated behavior reviewable

Create a candidate manifest before publication. Pin each proposed tree, its target Main commit, unchanged service versions, brief revision, fixtures, configuration and build identifiers. For several work items, assemble the prospective merged trees in isolation before touching Main. Test that exact combination. If two work items edit the same repository, show their ordering and any conflict.

Begin with a reproducible project test command or a link to an existing CI environment. Add managed, expiring environments only once the team knows what it needs. Show real services and substitutes separately. A simulated Billing response cannot establish that the actual Billing service deduplicates refunds. The existing [retained artifact preview](../../internal/previewsvc/service.go#L29) can support static evidence.

For every example show expected and observed behavior, who or what ran it, candidate ID, time, logs and result. Separate agent claims, independently collected check results and human observations. A missing run is **Untested**. A changed target is **Stale**. Explain why a check failed and let the tester attach a counterexample without giving them control of the agent.

Keep the [whole-candidate version check](../../internal/workspace/approve_thread.go#L44). Preserve personal reading progress by file and before/after content. Rebuild on target movement, show the delta, and request fresh acceptance for the new candidate. Keep unchanged reading history separate from permission to integrate.

**Exit test.** A reviewer with no access to the author's worker can reset the fixture, reproduce the duplicate refund and fail the example. The author can revise it. The reviewer sees only the relevant changes first. Stopped services, expired access, missing logs and out-of-date evidence cannot produce a pass.

### 4. Track integration and release independently

Keep the current conflict preflight. Persist expected and resulting heads for each repository and reconcile them after failure. If Billing fails after Orders merges, show **Partially integrated** and stop dependent promotion. Recheck actual heads before continuing. Offer a reviewed forward fix or revert. Never rerun the whole sequence blindly.

Record upstream pull requests, deployment versions and verification separately. For a compatible event change, deploy tolerant consumers first, enable the producer behind a flag, observe old and new consumers, then retire the old field in a later change. Keep deployment manual until a trusted integration supplies status.

**Exit test.** Fail the second repository write, then lose the final acknowledgement. Recovery accounts for each actual commit once. No partial result appears released. A person can identify what is running and who owns rollback.

## Run the pilot

**Before implementation**, use one Overview task per outcome and a linked Design room page for examples and decisions. Put the example in the dispatched description. Record the candidate and the human's observation in Review discussion before any local merge. A separate reviewer can still request changes. Use the upstream review rules for enforcement. Manually recheck abandoned prerequisites. This lets the team rehearse the process without assuming the proposed gates exist.

Use eight distinct accounts and project worktrees. Verify all four checkouts and how changes reach the real remotes. Confirm that the team can run the same seeded example twice. Exercise four builds plus review and retest under real quotas. [Stock Compose](../../compose.yaml#L67) sets global limits of four CPUs and 4 GiB. At [one CPU](../../internal/api/server.go#L813) and the default 1 GiB per worker, four workers exhaust [admission capacity](../../internal/store/workspace_admission.go#L95). Worker count warnings are separate. Measure actual usage before sizing the pilot. A busy personal agent can reject another run. Show available alternatives and preserve queued intent without duplicate dispatch.

Compare one baseline period with a pilot of similar work. Group results by risk and number of affected services. Use a short team debrief for small samples.

| Question | Measure and decision |
| --- | --- |
| Did the queue shrink? | Track time from ready for a person to the first substantive human action, plus active reviewer minutes per accepted feature. Aim for lower median effort and shorter long waits. Include design and retest time so the work cannot just move earlier. |
| Are people still exercising judgement? | Sample decisions. Ask the person to explain the intended behavior, what could fail and what they actually tried. Record whether they could change direction without a new agent run. Do not set quotas for rejected changes. |
| Did quality hold? | Track escaped defects, reversions, stale decisions and integration failures. Pause expansion for any protected merge without valid human evidence or a serious missed failure. |
| Can the team sustain more parallel work? | Check the oldest waiting decision, capacity failures and review load by person. Add a fifth active feature only when the team can still test and recover work without creating a queue behind one expert. |

## Review scope and validation

This review covers the software delivery journey on the current working tree. It combines source inspection, desktop and phone trace frames, 15 selected Chromium fixture tests and targeted Go tests for board, review, continuation and worktree behavior. The [four-member scenario](../../dashboard/tests/overview-polish.spec.ts#L576) uses mocked role-specific pages. An additional temporary Go test set a prerequisite to `closed` without acceptance and confirmed the dependent start returned HTTP 202. The prototype uses simulated data.

No live eight-person load test, production deployment, private repository setup or moderated usability study took place. Validate the proposed roles, capacity and timing thresholds with the team. The proposal changes no runtime behavior.
