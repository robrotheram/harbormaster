# Can eight developers stay in control of a feature?

19 December 2026 · Harbormaster pre-alpha · Local deployment built from the working tree at `96d69e1`, including uncommitted changes

**Keep the separate test, approval and integration decisions. Fix what happens after a human objects before piloting this with a team.** A colleague blocked a file. An unrelated edit and a fresh test let another person approve the change and the controller integrate it. The objection was still open. In another exercise, requesting changes in task review took away the controller’s in-app editing option.

## Repeat experiment on 19 December

We reran the scenarios on the same build in a fresh project with eight simulated members, four repositories and the same worker limits. This run separated the lab’s Docker subnets from the pool used to start workers. It also compared two routes for giving the same feedback.

### “Request changes” has two consequences

Jo controlled a notification task. Lena wanted one message when two shipments left together. We used the same two people, the same wording and the same task attempt to check what Jo could do next.

| Where Lena requested changes | What happened | What Jo could do |
| --- | --- | --- |
| [Feature test](../../dashboard/src/features/delivery/feature-detail.tsx#L610) | The feature moved to Changes requested. The task stayed in Awaiting review. | Edit the marker from two messages to one, prepare candidate 2 and return it to Lena. The downloaded source contained the fix. Lena accepted it with no additional agent run. |
| [Task review](../../dashboard/src/features/work/thread-review.tsx#L1087) after that retest | The task moved to Changes requested. The feature header said “Accepted · Refresh candidate” while the body still instructed Jo to approve and integrate. | The server rejected an edit on that same task with `WORK_STATE_CONFLICT`. In the separate retry exercise a new agent attempt used the original specification. |

**Recommendation.** Give the controller the same safe editing and feedback options through either route. Keep earlier test results in history and replace approval instructions with the current correction request.

### What repeated and what changed

- **Blocking objection.** Both runs allowed integration with the original blocker still open after an unrelated edit and retest. This is the first issue to fix.
- **Overlapping changes.** After one change landed, both remaining feature sheets said “Accepted · Integrate changes”. One had a same-file conflict. The other needed a new test and fresh approval, then integrated successfully.
- **Capacity.** The first four tasks reached review on four workers. Four additional starts returned quota errors with zero active runs. After freeing one slot, the first manual retry reached review without the previous Docker address error.
- **Browser behavior.** All 12 layout measurements and all seven review scenarios reproduced. The four live draft checks again discarded both fields on Escape with no write requests. In the concurrent edit test the second save failed twice. Reopening the latest brief discarded the second editor’s draft.
- **Recovery.** We verified the original four reviews before forcibly stopping all four running lab workers. Each review remained readable while the workers were down and had the same version after restart. This narrows the investigation. The earlier host reboot also interrupted other services and storage, and the cause of the missing directories remains unknown.

This was a targeted repeat of the workflow experiments. The full browser suite and deployment checks below belong to the first run.

## What we tested

- Eight synthetic members joined an isolated project with Orders, Billing, Stock and Mail. The stack ran the deployed application images, PostgreSQL, Docker workers and Git with fixture inference. The experiments used small text files to make changes easy to verify. No customer transactions, service builds or external releases took place.
- Scripted browser sessions used the compiled dashboard with controlled responses for role changes, review failures and queue layouts. Those observations describe what the interface displayed. The findings below identify which actions also ran against the actual server.
- The live check opened both existing projects and filled unsaved drafts at desktop and phone widths. It sent no write requests. The experiments used no real participants, so they tell us which actions are possible and which fail. We still need to measure comprehension, effort and trust with developers.

## Three changes to make before the pilot

### 1. Require a decision on unresolved blockers

**Reproduced through integration on the isolated server.** One participant blocked an Orders deployment marker. Approval correctly failed with `WORKTREE_REVIEW_BLOCKED`. The controller changed only the retry marker. The deployment file’s fingerprint stayed identical. The server required a fresh test and rejected the controller’s attempt to sign off in the tester’s place.

Once the assigned tester passed the new candidate, approval succeeded. After a normal worker stop and start, the controller integrated the revision. The original discussion was still marked blocking and unresolved. In the separate browser exercise the interface moved the objection under “Earlier revision”.

The [server check](../../internal/api/review_discussion.go#L126) and [review view](../../dashboard/src/features/work/thread-review.tsx#L492) count blockers only when both the attempt and entire revision match. A person who blocks a file can reasonably expect that file to stay blocked.

**Change.** Carry unresolved blockers forward when the affected file is unchanged. If the file changed, ask the reviewer to confirm the fix or explicitly withdraw the objection. Show the original comment and the relevant diff. Recheck at approval and integration. If discussions cannot load, show that status and disable the decision until the check succeeds.

**Pass condition.** An unrelated edit, a new attempt, or moving Main cannot silently clear an unresolved concern. An authorized resolution records who made it and why.

### 2. Make a correction easier than a blind retry

**Reproduced on the isolated server and in the browser.** A reviewer requested that two shipments leaving together produce one notification. This correctly started no new work. The task moved to `changes_requested`. The controller’s direct file edit then failed with `WORK_STATE_CONFLICT`. The [editor](../../dashboard/src/features/project-files/edit-checkout.tsx#L30) only appears while the task is awaiting review.

“Retry task” created a new attempt with the same specification path and digest. The reviewer’s note remained attached to the previous attempt. The browser showed that note, left the composer blank and sent no revised instructions when Retry was clicked. See the [retry path](../../internal/orchestration/work_attempts.go#L42). This checks what instructions were submitted. It cannot predict how a real model would behave.

**Change.** After a change request, show the failing example beside **Fix it myself**, **Draft instructions from feedback** and **Discuss**. Allow scoped edits with the same version checks and invalidate any earlier approval. Require the controller to send the draft explicitly. Label the original retry **Run original instructions again**.

**Pass condition.** The controller can fix the notification, inspect the diff and return it to the original tester with zero extra agent runs. A delegated correction sends the human-edited instructions exactly once.

### 3. Recheck other features when a teammate integrates

Three developers each prepared an Orders candidate from the same base. All three passed their assigned tests and received approval. We then integrated the first one.

| Other work | What the isolated server and dashboard did | What the owner needs |
| --- | --- | --- |
| Same file, different proposed contents | The feature still said “Accepted · Integrate changes”. Integration and preparation of a fresh candidate both reported a merge conflict. | Name the changed file and the feature that landed. Offer a way to resolve the conflict before requesting another test. |
| Different file in Orders | The previous approval remained recorded. Integration rejected the stale candidate. Preparing a new one worked. A new test alone was insufficient. A fresh approval allowed integration. | Explain what changed in Main and show the difference from the last tested version before asking someone to repeat their work. |

**Change.** Update affected feature rows when Main moves. Distinguish a file conflict from a clean change that still needs a retest. Preserve past decisions in history. The [server already checks the current candidate](../../internal/api/feature_candidate.go#L93).

**Pass condition.** A developer can identify which feature needs a conflict resolved and which needs a retest from Overview, before trying to integrate either one.

## Where the eight-person workflow stalled

**Four idle workers used all available capacity.** Four simultaneous Orders tasks reached review on separate workers. Their peers could not add tasks as the owners, and resubmitting a stale request created no duplicate. With the four workers ready and zero active runs, the other four starts all returned `429 QUOTA_EXCEEDED`. All four tasks remained planned. The deployed configuration reserves one CPU and 1 GiB per worker against four CPUs and 4 GiB total.

After one worker stopped, the pending tasks were still planned three seconds later. The first manual retry also ran into Docker bridge exhaustion on the host shared by both stacks. Releasing the stopped **test** worker’s bridge allowed the retry to reach review exactly once. This second limit was specific to the test host. Show available slots and idle reservations, offer a visible queue with cancellation, and let people release compute while keeping the review accessible. Check host capacity before raising limits.

**The oldest request moved to the back.** In the browser fixture a candidate had been ready for a day. Updating only its linked task moved it from first to fourth and displayed “1m ago”. Sort by time waiting for the person and show task activity separately.

**The controller could miss the handoff.** When the tester requested changes, the owner saw “Address feedback” with the note. A different person controlling the task saw it only under Watching. Offer the owner an explicit handoff to that person. For an unassigned test, a member was told to edit a brief they could not edit. Show who can assign it and let a member volunteer.

**Overlap warnings crowded out actions.** With eight Orders features and two shared contracts the phone displayed sixteen links above the list, using 444 pixels. The first action began 874 pixels from the top of a 740-pixel screen. The desktop showed all four assigned actions. Collapse the repeated lists behind a keyboard- and touch-accessible disclosure, keeping the affected owners and files available.

| Orders features | Shared contracts | Desktop actions visible at 1440 × 900 | Phone actions visible at 320 × 740 |
| --- | --- | --- | --- |
| 4 | 0 | 2 of 2 | 2 of 2 |
| 4 | 1 | 2 of 2 | 1 of 2 |
| 4 | 2 | 2 of 2 | 1 of 2 |
| 8 | 0 | 4 of 4 | 2 of 4 |
| 8 | 1 | 4 of 4 | 1 of 4 |
| 8 | 2 | 4 of 4 | 0 of 4 |

Each case started in Open and selected Needs me once. We counted an action only when it fit vertically and the browser could hit its center. The fixtures also included three other open features.

## Where work was lost or became hard to find

- **Concurrent brief edits.** Two browser sessions opened revision 2. One saved a new title. The second changed only the example. The second save correctly failed, kept the draft and advised trying again. Save sent revision 2 again and failed again. Cancel and reopen loaded revision 3 and discarded the second example. Offer a comparison and let the author apply their change to the latest brief.
- **Accidental dismissal.** Escape discarded both completed fields of a new feature without warning in four live checks across two projects and two viewport widths. Preserve an unsent draft or ask before discarding it.
- **Reviewer departure.** A simulated revoked reviewer still appeared in “Waiting for …” while a disabled selector said “Any project member”. Reassignment by an administrator worked. Route the problem to someone with that permission.
- **Finding a teammate.** Searching by email missed features where that person only controlled a linked task. Searching for the signed-in tester’s own email returned zero of six related features. Searching “you” found five. Index the underlying identities separately from the display label.
- **Returning to a review.** Reloading the same tab preserved three viewed files out of four. A fresh tab for the same person on the same revision showed zero. Preserve progress across sessions and reset only the files whose contents change.
- **Missing checkouts after an interruption.** After a host reboot the lab database showed four tasks awaiting review. Their checkout directories were absent from the shared test volume. We could not establish when they disappeared. A controlled worker stop and restart later preserved the two files, candidate version and approval. Treat the abrupt interruption as an open recovery question. Check for a readable checkout before advertising review and provide a recovery action when it is missing.

## What to keep

The assigned tester matters. The server rejected self-acceptance of shared work and required retesting after an edit. Asking the team a question did not start an agent. A failed feedback submission preserved the draft. Approval and integration were separate decisions. Keep those properties while making the next human action clearer.

## Deployment and regression checks

- Both live projects opened after the restart. The database retained two projects, three workers, 26 work items, 54 attempts, 13 board entries and seven project files. The previously running worker returned to Ready.
- All 43,510 checkout files and links matched the backup across both live projects. Only internal RustFS metadata differed in the project file store. The lab’s missing checkout directories were confined to disposable test data.
- Across the original and resumed browser runs, 276 Chromium cases and 13 of 14 Firefox cases passed at the standard timeout. The remaining Firefox case opens 15 diagram types. It exceeded 30 seconds twice and passed in 39.2 seconds with a 90-second limit. Four network interruptions and one 10-pixel overflow at a 320-pixel width with doubled text cleared on rerun. The overflow remains worth checking on a real phone.
- The isolated smoke test retained results across a worker restart. A separate two-repository exercise verified a manual marker-file correction, rejection of a stale edit and both integration receipts. The release and verification entries were simulated.

## Next session with real developers

Pair the eight developers across four services. Give four owners simultaneous Orders changes, including one overlapping file. Have a tester report a duplicated effect, a reviewer block a separate file, and a controller fix the issue manually. Then let one approved feature land while the others are open. Rotate roles.

Observe whether people can name the person who acts next, explain what is blocked, find their oldest request, make a correction without starting an agent and identify which test evidence is still valid. Record unnecessary retries, repeated tests, lost drafts and time spent waiting for a person versus a worker. Ask each participant what they believed approval would do before they click it.
