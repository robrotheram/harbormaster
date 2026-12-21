+++
title = "Review a task"
+++

Open the task in **Overview** and select **Review**. Project members can inspect shared outputs, worktree changes, and review comments. The controller's private instructions, agent replies, and tool history stay out of the team review.

## Review changes together

Compare the changes with the task description and the feature's acceptance example. Select a path to inspect its changes. Check reported results against the output and the human test observations.

For your own run, expand **Latest handoff** above the diff to compare your request with the agent's account of the work. **Other changes** lists files the agent did not mention. **Next unviewed** starts with those files.

Select **Ask the team about this revision** to draft a question in **Discussion**. Edit the draft, then select **Post question**. Project members can reply without starting the agent or changing the review decision. The question stays with the version you inspected. The controller can give the agent new instructions in **Conversation**. Sending another request starts another run and supersedes the current review.

1. Scroll through the changes or use the file tree to jump to a path. Use **Unified** or **Split** to compare versions. On a phone, switch between **Files**, **Diff** and **Discussion**.
2. Click a line number or drag across line numbers on one side of the diff, then select **Comment**. Shift-click a line number to extend the selection. For a quick comment, use **+** beside a line. The speech bubble in the file header adds a file comment. Open **Discussion** for general feedback.
3. Open threads appear in the diff. **Reply** to discuss a change or **Resolve** the thread when it is addressed. Find a resolved thread under **Discussion** → **Resolved** to reopen it.
4. Select a comment's path in **Discussion** to return to the file or lines. For an earlier blocker, use **View current diff** when the file still appears in the changes. The original line numbers refer to the earlier revision.
5. Tick **Viewed** as you finish each file. The file folds up and the progress bar updates. Select the path to read it again. Select **Unviewed files only** to narrow the file list. Your tab remembers viewed files across reloads when session storage is available. A file returns to the list when its path or diff changes. Older workers without file fingerprints reset progress on a refresh or revision change.

For keyboard selection, activate **Select lines**. Use the up and down arrows to move, hold Shift to extend the range, and press Enter to comment or Esc to clear. In Workspace files, use the same controls to ask the agent to explain selected lines.

On desktop, drag the left edge of **Discussion** or focus the divider and use the arrow keys. Double-click or press Enter to reset the width. Your browser remembers separate widths for **Discussion** and **Task details**.

Use **Open full file** in a diff header to inspect the complete file at the reviewed revision. Switch between **Before** and **After** for modified files. Close the file to return to the same spot in the diff. The project file browser, Workspace files and Review share line wrapping and diff layout preferences until you reload the dashboard.

Image changes appear in the diff. Select an image to enlarge it. **Before** shows the original file and **After** shows the proposed version. Use the download icon to save either version. For other binary formats, Review shows the first 64 bytes. Each file can be up to 16 MiB.

Comments are shared with project members and leave the agent idle. Tick **Block integration** for a concern that must be addressed before a merge. A blocker follows the task across edits, new attempts and handoffs. Approval and integration pause while a blocker is open or the discussion cannot be checked.

Anyone on the project can reply or reopen a thread. The person who raised a blocker, a project administrator or an operator can select **Resolve**, explain how the concern was addressed and select **Confirm resolution**. The discussion keeps the reason and who recorded it. Reopening a blocker after approval pauses integration.

Use **Finish review** to make a formal review decision. When requesting changes, select open comments to add their text and location to your draft. The picker includes unresolved blockers from earlier revisions. Edit the draft before selecting **Send change request**.

## Respond to feedback

Open **Review** or **Conversation** after a failed feature test or a task change request. As the task controller, choose how to respond.

- Select **Fix it myself** and edit a text file in the task checkout. Saving the correction keeps the same attempt, returns the task to review and clears its approval.
- Select **Draft instructions from feedback** or **Add feedback to draft** to put the feedback alongside your own instructions. Edit the draft before sending. Only sending starts a new run.
- Select **Discuss** to talk through the issue with the team without running the agent.

After a correction, prepare and test a new candidate for a linked feature. Earlier observations stay in the feature history. Resolve any remaining blockers before approving the revision.

## Inspect outputs in Workspace

Open the agent from **Workspaces**. For another person's task, open **Outputs** to inspect the files shared with your team.

- **Preview** opens the live web app when available. **Output** shows charts and images for the selected revision. For your own software run, read the agent reply in **Chat**.
- **Files** lists changed, saved, and linked files. Inspect saved files to review the contents retained for that revision. **Recorded edits** can include requests that failed.
- **Agent review** under **Files** starts a separate research task. You can add its findings to your message for the agent.

![The Files review pane showing a retained report and Approve this revision.](../../static/screenshots/review.png)

## Send visual feedback

As the controller, use these steps to send private feedback to your agent. To share feedback with the team, post it in **Discussion**.

1. Open the live web preview and select **Markup**.
2. Drag a rectangle around the part of the page you want to change.
3. Write the change in the matching numbered comment. Scroll the app and repeat for up to six areas.
4. Send the message in the Workspace composer. If a worktree review is pending, the button reads **Start another run**. The agent receives one annotated image with the selected areas and their comments. Add an overall message in the composer if needed.

Open **Chat** to see the sent image below your message. To include an existing PNG or JPEG, open **Attach screenshot** in the composer. The request can include up to four images, including the annotated preview. Harbormaster limits each image to 1920 pixels on the longest side and 1 MiB.

## Hand a task to another controller

1. Wait for the current run to finish or stop it. Add a review comment with the decision, outstanding checks, and any files the next person needs.
2. In **Task settings**, choose the next **Agent controller** and select **Save changes**. Changing the controller clears pending approval.
3. The new controller opens the task in **Overview**. They can inspect the same project worktree, shared outputs, and review discussion. Their first message starts a private conversation on their own worker.

The new controller cannot read the previous controller's messages. Private worker files and native sessions stay on the original worker. Moving your own conversation to another worker can carry over your own earlier requests and replies.

## Decide the revision

Open **Task settings** to see who directs the agent and who reviews the work. A controller can assign a required reviewer. Once assigned, only a project administrator or operator can replace or remove that reviewer. A change of controller or reviewer clears pending approval.

For a worktree linked to a feature, test and accept the current feature candidate first. Check the service versions in **Proposed changes**. Compare the observed results with the feature's example.

1. In **Review**, select **Finish review**. If the result needs work, select **Request changes** and describe the failure. The controller can reproduce it and choose how to respond.
2. If the result meets the request, record what you verified and select **Approve revision**. This records who approved the exact attempt, worktree changes and Main versions. Main stays unchanged.
3. The controller opens **Review** and selects **Integrate**. Check which repositories will change. Enter a commit message if needed, then select **Merge into local Main**. If Main already contains the work, select **Complete task**.

A single person can perform both actions when eligible. Integration completes the task locally. Upstream publication and deployment remain separate.

To abandon the work, the controller opens **Review options** and selects **Discard work…**. Check the affected files before confirming. This removes unmerged commits and edits from the task's worktrees, leaves Main untouched and closes the task without approval.

If the candidate or Main changes, refresh **Review** and check the new version before approving again. If only some repositories merged, expand **Partially integrated**. Check each resulting commit, resolve the failure and inspect the remaining changes. Recheck any linked feature candidate. Integration skips commits already in Main.

For private worker files, choose **Approve this revision** in task settings. Use the conversation history to revisit earlier revisions and decisions. To request more work after completion, send another message from the same task.
