+++
title = "Review a task"
+++

To review your own work, find the thread in **Workspaces** and select **Review**. You can also open a team task in **Overview** and select **Review**. Project members can inspect shared outputs, worktree changes, and review comments. The controller's private instructions, agent replies, and tool history stay out of the team review.

## Choose where to start

When a worktree has changes, **Review** opens on **AI review**. **Summary** lists what changed in this revision. For your own run, it also shows the agent’s private reply. Later edits can change the files after the agent replies.

**Merge risk** highlights conflicts, blocking comments, required tests and other concerns. **Security** shows the scan status and up to three current findings. When there are findings, select **View report** to expand the full list in the card. Under **Files to inspect**, select a path to open its diff, or select **Full diff** to browse all changes.

Opening the summary does not start an agent. If you [ask an agent for a second opinion](#ask-an-agent-for-a-second-opinion), its findings appear in **AI review** for that revision during this dashboard session.

Select **Ticket** beside the thread title to read the shared ticket without leaving your work. On a phone, look for the ticket icon and number. If the thread has no number, select **Details**. The drawer shows the description, assignee, priority and any linked feature. Select the ticket number inside the drawer to edit the ticket on the board.

If the feature has linked GitHub pull requests or GitLab merge requests, **CI checks** shows the source and target branches, check results and links to failed checks when available. Use **Refresh CI checks** to fetch current results. **Source passed** applies to the published source commit. Check whether your local revision includes more changes.

By default, CI status is informational. If the project requires [passing CI builds](issue-board.md#choose-where-to-review-and-merge), **Finish review** waits for checks on linked changes before local approval and integration. You can still inspect files, request changes and publish fixes. GitHub or GitLab decides whether a remote merge can proceed.

In **Review**, the ticket drawer suggests one file under **Review next** and explains why. Select it to jump to the diff. For your own run, **Agent reply** shows the agent’s final message. Expand **Your request** to compare it with your instructions. These messages stay private. Check the actual results in CI and Preview.

In **Full diff**, select **Suggested** at the bottom of the file sidebar. On a phone, open **Files** first. The list suggests up to five files and gives a short reason for each. A higher rating means the file deserves earlier attention. For example, a new Critical finding raises a lockfile to 5/5. Merge conflicts and human blockers take precedence. Private instructions and agent replies never affect ratings.

To hide the numbers, open **Task settings** and clear **Show priority ratings**. The reasons, order and warnings stay visible. **Related changes** links matching tests or files named together in a shared contract. A large edit with no matching test change may warrant another look. Existing tests may still cover that code.

Under **Project settings → General → Review priorities**, project administrators can set a **Minimum rating** of 3, 4 or 5 and select **Save rating**. The minimum applies to suggestions across the project root and all repositories. Choose **Automatic** to clear it. Existing file and directory priorities stay in effect until you remove them. Ratings never change approval rules.

Choose which files to inspect. **Viewed** is an optional bookmark for your own progress. In **Suggested**, the count covers only the suggested files. Select **All files** to see the full diff and your overall progress. You can finish a review even if you have marked no files **Viewed**.

To test the app, open **Preview** and select **Web**. The controller can [mark up the running app](#send-visual-feedback). Select **Review** to return to the code.

### Inspect security findings

In **AI review**, the **Security** card shows Trivy findings across the task, including unchanged files. The scan compares the proposed files with their merge base in each repository. Search for a package, rule or path, or filter by severity, type and change. **New**, **Existing** and **Unknown** count toward the total. Choose **Fixed** to see findings present only in the baseline.

Select a changed path to open its diff. **Security findings** under the diff shows the current findings for that file. **Back to Security** returns to your filtered list.

A new suspected secret or Critical finding appears in the card, above the diff and in **Finish review**. Select the warning to see the affected rows. You can still approve under the normal review rules. A reviewer can choose **Discuss** and **Block integration** to require a human resolution. Recording a possible false positive or accepted risk leaves the finding visible.

Select current findings to prepare a single editable response.

- **Request changes** fills in feedback for the reviewer. Check the draft before sending. The limit is 1,000 characters.
- **Create task** opens a follow-up you can save to Planned without starting an agent.
- **Draft instructions** appends the selected fixes to the controller’s private draft. Only sending starts another run.

If a scan is unavailable, the card explains why. Select **Retry scan** to check the same revision again. Trivy requires an isolated project reader. Docker provides one for project worktrees. Kubernetes requires the operator to [enable a reader for the project](deployment.md#kubernetes-review-readers).

The vulnerability database updates automatically. If the first download is still running, the report can show secret and configuration findings while dependency checks are unavailable. Use **Rescan** after the update.

An incomplete scan lists skipped checks or inputs. An empty result covers only the checks that ran. Review, approval and integration remain available while a scan runs or if it fails. GitHub and GitLab retain their own review policies.

### Ask an agent for a second opinion

If you can start tasks, select **Ask an agent** in **AI review** or in the **Suggested** toolbar.

1. Choose up to three files with text changes. Add an optional question, such as "What happens if a customer submits the form twice?"
2. Expand **Preview what the agent will receive**. Harbormaster withholds diffs if the scan is incomplete, either side contains a suspected secret, or it cannot verify coverage. Remove flagged selections and check the remaining excerpts for sensitive data or missing context.
3. Select **Start agent review**. A separate research task reviews those excerpts for merge risks and security concerns, then suggests lines to inspect and tests to try.
4. Check the suggestions against the code and the running app. The agent's response does not approve or merge the changes.

## Review changes together

Project members can discuss changes without starting the agent or changing the review decision.

- For a file, select the speech bubble in its header. The count shows open threads on the current revision. Replies do not increase the count.
- For a line, select **+** beside it. For a range, drag across line numbers on one side of the diff and select **Comment**. Shift-click a line number to extend the selection.
- For a general comment, open **Discussion**. To draft a question about the revision, open the ticket drawer and select **Ask the team**. Edit the draft before you select **Post question**. The question stays with the revision you inspected.

The speech bubble opens **Discussion** for that file. Select a thread to read it and choose **Reply** or **Resolve**. Opening another thread collapses the first. To clear the filter, select **Show all discussions** beside the file name. To reopen a thread, find it under **Resolved** and select **Reopen**.

Select a file path or line number in **Discussion** to see the code while keeping the thread and your draft open. On narrow screens, the code appears above the discussion. Select **Diff** or **Discussion** to give that panel the full view.

For an earlier blocker, select **View current diff** if the file still appears in the changes. The original line numbers refer to the earlier revision.

Select **Block integration** for a concern that must be addressed before a merge. A blocker follows the task across edits, new attempts, and handoffs. Approval and integration pause while a blocker is open or the discussion cannot be checked.

The person who raised a blocker, a project administrator, or an operator can select **Resolve**. Explain how you addressed the concern, then select **Confirm resolution**. The discussion keeps the reason and who recorded it. Reopening a blocker after approval pauses integration.

Use **Finish review** to make a formal review decision. When requesting changes, select open comments to add their text and location to your draft. The picker includes unresolved blockers from earlier revisions. Edit the draft before selecting **Send change request**.

## Inspect the diff

In **Task settings**, choose **Unified** or **Split** for the diff. Select **Wrap lines** to read long lines without scrolling sideways. On a phone, switch between **Files**, **Diff**, and **Discussion**.

Select **Viewed** as you finish each file. The file folds up and the progress bar updates. Select the path to read it again. Select **Unviewed files only** to narrow the file list. Signed-in reviewers can resume on this device. Local operators keep progress in the current tab. When the browser has a complete earlier comparison, **Changed since your last review** highlights files with a different path or diff. A change clears that file’s mark. Older workers without file fingerprints cannot restore marks across revisions.

For keyboard selection, activate **Select lines**. Use the up and down arrows to move. Hold Shift to extend the range. Press Enter to comment or Esc to clear. In **Run files**, use the same controls to ask the agent to explain selected lines.

On desktop, drag the left edge of **Discussion** or focus the divider and use the arrow keys. Double-click or press Enter to reset the width. Your browser remembers the width of **Discussion**.

Use **Open full file** in a diff header to inspect the complete file at the reviewed revision. Switch between **Before** and **After** for modified files. Close the file to return to the same spot in the diff. **Project files**, **Run files**, and **Review** share line wrapping and diff layout preferences until you reload the dashboard.

Image changes appear in the diff. Select an image to enlarge it. **Before** shows the original file and **After** shows the proposed version. Use the download icon to save either version. For other binary formats, Review shows the first 64 bytes. Each file can be up to 16 MiB.

## Respond to feedback

Open **Review** or **Conversation** after a failed feature test or a task change request. As the task controller, choose how to respond.

- Open [**Editor**](user-guide.md#edit-a-task-worktree) to create, edit, or delete files in the task worktree. You can also select **Fix it myself** to correct an existing text file. Saving or deleting a file keeps the same attempt, returns the task to review, and clears its approval.
- Select **Draft instructions from feedback** or **Add feedback to draft** to put the feedback alongside your own instructions. Edit the draft before sending. Only sending starts a new run.
- Select **Discuss** to talk through the issue with the team without running the agent.

After a correction, prepare a new candidate if the feature needs testing. Earlier observations stay in the feature history. Resolve any remaining blockers before approving the revision.

## Inspect outputs in Workspace

Open the agent from **Workspaces**. For another person's task, open **Outputs** to inspect the files shared with your team.

- **Preview** opens the live web app when available. **Output** shows charts and images for the selected revision. For your own software run, read the agent reply in **Chat**.
- In **Editor**, open **Run files** to see changed, saved, and linked files. For threads without a project worktree, open **Files**. Inspect saved files to review the contents retained for that revision. **Recorded edits** can include requests that failed.
- **Agent review** in the run's file list starts a separate research task. You can add its findings to your message for the agent.

![The Files review pane showing a retained report and Approve this revision.](../../static/screenshots/review.png)

## Send visual feedback

As the controller, send private notes to your agent from **Preview**. Use **Discussion** for feedback the team needs to see.

1. In the [live web preview](application-previews.md#open-a-website), select **Markup**.
2. Tap or click to place a numbered pin, or drag a rectangle around an area.
3. Describe the change in **Preview notes**. Repeat for up to six pins or areas. Select a number to edit its note.
4. Check the notes and add any overall instructions in the composer. Sending starts a new run and supersedes the current review. If a review is pending, select **Start another run**. The agent receives the notes with one annotated image.

To place a pin with the keyboard, focus **Markup** and press Enter. Move with the arrow keys. Hold Shift to move one pixel at a time. Press Enter to place the pin or Esc to cancel.

Open **Chat** to see the sent image below your message. To include an existing PNG or JPEG, open **Attach screenshot** in the composer. The request can include up to four images, including the annotated preview. Harbormaster limits each image to 1920 pixels on the longest side and 1 MiB.

## Hand a task to another controller

1. Wait for the current run to finish or stop it. Add a review comment with the decision, outstanding checks, and any files the next person needs.
2. In **Task settings**, choose the next **Agent controller** and select **Save changes**. Changing the controller clears pending approval.
3. The new controller opens the task in **Overview**. They can inspect the same project worktree, shared outputs, and review discussion. Their first message starts a private conversation on their own worker.

The new controller cannot read the previous controller's messages. Private worker files and native sessions stay on the original worker. Moving your own conversation to another worker can carry over your own earlier requests and replies.

## Focus on the changes that need judgment

Open the feature candidate and find **Review focus**. Start with changes outside the brief, files mentioned in feedback, and changes to contracts or deployment. These labels come from file names, scope, and references in the brief or feedback. They give you a starting point. Open the task review for the full diff.

When both candidates have complete file lists, use **Since candidate** to revisit changed files. Use **All files** to see the rest. If the list is incomplete, check each linked task.

For a second opinion, select **Ask an agent**. Choose up to three patches and enter a question about a failure you want to rule out. Check **Preview what the agent will receive** for sensitive data and truncated excerpts. Select **Start agent review** to send the request to a separate research task. Check its advice against the code and tests. The agent cannot approve a revision.

## Publish a task branch

If you control an idle task and have terminal access, choose **Open terminal to commit or push** in **Review → Finish review**. If **Finish review** is unavailable, look in **Task settings**. The terminal starts in the task checkout. In a project with several repositories, change to the repository you want to publish.

1. Run `git status` and check that you are on the expected `task/WORK_ID` branch. Check the destination with `git remote -v`.
2. Stage the files you intend to publish and commit them with Git. If the task branch already has the commits you want, skip this step.
3. Push the task branch using the worker's Git credentials. For example, if your remote is `origin`, run `git push -u origin HEAD`. The remote decides whether to accept the push.

You can publish before approval to start CI or open a pull or merge request. Select **Review changes** to return to the task. A new commit changes the revision, so check it before approving. Harbormaster never pushes automatically.

## Decide the revision

Open **Task settings** to see who directs the agent and who reviews the work. A controller can assign a required reviewer. Once assigned, only a project administrator or operator can replace or remove that reviewer. A change of controller or reviewer clears pending approval.

For large changes, you can base your decision on the running app, test results and a few important files. **Finish review** shows the scope of approval. When available, **Show suggested files** takes you straight to a shortlist. Approving covers the entire revision, including files you skipped. It leaves your **Viewed** marks untouched.

Check the [project review policy](issue-board.md#choose-where-to-review-and-merge). For **Review and merge on GitHub or GitLab**, use the linked request to approve and merge, then [record the result](issue-board.md#integrate-and-verify).

With **Local review**, go straight to approval for a task on its own or a **Local and reversible** feature in **Building** with no named tester. If the feature has an active test, a named tester, or shared or critical risk, open the linked feature and [check that the tester accepted the current candidate](issue-board.md#try-the-combined-result) before approving.

1. In **Review**, select **Finish review**. If the result needs work, select **Request changes** and describe the failure. The controller can reproduce it and choose how to respond.
2. Check each repository's target branch and commit. If the result meets the request, record what you verified and select **Approve**. This records who approved the exact attempt, worktree changes, and target commits. The target branches stay unchanged.
3. The controller opens **Review** and selects **Integrate**. Check which repositories will change. Enter a commit message if needed, then confirm the merge into the displayed local branches. If the targets already contain the work, select **Complete task**.

A single person can perform both actions when eligible. Integration completes the task locally. Upstream publication and deployment remain separate.

To abandon the work, the controller opens **Task settings** in **Review** and selects **Discard work…**. Check the affected files before confirming. This removes unmerged commits and edits from the task's worktrees, leaves the target branches untouched, and closes the task without approval.

If the candidate or a target changes, select **Refresh review** in **Task settings**. Check the new version before approving again.

If integration stops, look for **Integration interrupted** or **Partially integrated** in **Review**. Check each resulting commit, resolve the failure, and inspect the remaining changes. Recheck any linked feature candidate. Integration skips commits already on the target.

For private worker files, choose **Approve this revision** in **Task settings**. Use the conversation history to revisit earlier revisions and decisions. To request more work after completion, send another message from the same task.
