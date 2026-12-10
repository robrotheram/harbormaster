+++
title = "Review a task in Workspace"
+++

Open the task's thread and select **Workspace**.

- **Preview** opens the live web app when available. **Output** shows charts and images for the selected revision. Read the agent reply in **Conversation**.
- **Files** lists changed, saved, and linked files. Inspect saved files to review the contents retained for that revision. **Recorded edits** can include requests that failed.
- **Agent review** under **Files** starts a separate research task. You can add its findings to your message for the agent.

![The Files review pane showing a retained report and Approve this revision.](../../static/screenshots/review.png)

## Send visual feedback

1. Open the live web preview and select **Markup**.
2. Drag a rectangle around the part of the page you want to change.
3. Write the change in the matching numbered comment. Scroll the app and repeat for up to six areas.
4. Select **Send** in the Workspace composer. The agent receives one annotated image with the selected areas and their comments. Add an overall message in the composer if needed.

Open **Conversation** to see the sent image below your message. To include an existing PNG or JPEG, open **Attach screenshots** in the composer. The request can include up to four images, including the annotated preview. Harbormaster limits each image to 1920 pixels on the longest side and 1 MiB.

## Decide the revision

For a project worktree, open **Review** and select **Approve and complete task**. For private worker files, select **Approve this revision** in task settings. If you are the assigned reviewer and the task has a different controller, select **Request changes** and describe what needs to change. The controller can read the feedback on the reviewed revision.

Use the conversation history to revisit earlier revisions and decisions. To request more work after completion, send another message from the same task.
