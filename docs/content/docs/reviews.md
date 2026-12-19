+++
title = "Review a task"
+++

Open the task's thread and select **Review** to discuss the work with project members.

## Review changes together

Expand **Latest handoff** above the diff to compare it with the agent’s handoff. Select a path to inspect its changes. **Other changes** lists files whose names weren’t found in the handoff. **Next unviewed** starts with those files. The handoff is the agent’s account of the work. Check any reported results against the task output. If you control the task, you can draft a question about verification and up to eight other changed files. Review and edit it in **Conversation** before sending.

1. Scroll through the changes or use the file tree to jump to a path. Use **Unified** or **Split** to compare versions. On a phone, switch between **Files**, **Diff** and **Discussion**.
2. Click a line number or drag across line numbers on one side of the diff, then select **Comment**. Shift-click a line number to extend the selection. For a quick comment, use **+** beside a line. The speech bubble in the file header adds a file comment. Open **Discussion** for general feedback.
3. Open threads appear in the diff. **Reply** to discuss a change or **Resolve** the thread when it is addressed. Find a resolved thread under **Discussion** → **Resolved** to reopen it.
4. Select a comment's path in **Discussion** to return to the file or lines. **Earlier revision** comments stay readable, with links disabled to avoid pointing to unrelated lines.
5. Tick **Viewed** as you finish each file. The file folds up and the progress bar updates. Select the path to read it again. These checks are personal and reset when the diff changes or you reload the page.

For keyboard selection, activate **Select lines**. Use the up and down arrows to move, hold Shift to extend the range, and press Enter to comment or Esc to clear. In Workspace files, use the same controls to ask the agent to explain selected lines.

On desktop, drag the left edge of **Discussion** or focus the divider and use the arrow keys. Double-click or press Enter to reset the width. Your browser remembers separate widths for **Discussion** and **Task details**.

Use **Open full file** in a diff header to inspect the complete file at the reviewed revision. Switch between **Before** and **After** for modified files. Close the file to return to the same spot in the diff. The project file browser, Workspace files and Review share line wrapping and diff layout preferences until you reload the dashboard.

Image changes appear in the diff. Select an image to enlarge it. **Before** shows the original file and **After** shows the proposed version. Use the download icon to save either version. For other binary formats, Review shows the first 64 bytes. Each file can be up to 16 MiB.

Comments are shared with project members. They do not send instructions to the agent or change the task's approval status. Use **Finish review** to make a formal review decision. When requesting changes, select open comments to add their text and location to your draft. Comments from earlier revisions and resolved threads stay out of the picker. Edit the draft before selecting **Send change request**.

## Inspect outputs in Workspace

Select **Workspace** in the task's thread.

- **Preview** opens the live web app when available. **Output** shows charts and images for the selected revision. Read the agent reply in **Conversation**.
- **Files** lists changed, saved, and linked files. Inspect saved files to review the contents retained for that revision. **Recorded edits** can include requests that failed.
- **Agent review** under **Files** starts a separate research task. You can add its findings to your message for the agent.

![The Files review pane showing a retained report and Approve this revision.](../../static/screenshots/review.png)

## Send visual feedback

1. Open the live web preview and select **Markup**.
2. Drag a rectangle around the part of the page you want to change.
3. Write the change in the matching numbered comment. Scroll the app and repeat for up to six areas.
4. Select **Send** in the Workspace composer. The agent receives one annotated image with the selected areas and their comments. Add an overall message in the composer if needed.

Open **Conversation** to see the sent image below your message. To include an existing PNG or JPEG, open **Attach screenshot** in the composer. The request can include up to four images, including the annotated preview. Harbormaster limits each image to 1920 pixels on the longest side and 1 MiB.

## Decide the revision

For a project worktree, open **Review** → **Finish review** and select **Approve and complete task**. For private worker files, select **Approve this revision** in task settings. If you are the assigned reviewer and the task has a different controller, select **Request changes** and describe what needs to change. The controller can read the feedback on the reviewed revision.

Use the conversation history to revisit earlier revisions and decisions. To request more work after completion, send another message from the same task.
