+++
title = "Run your first agent task"
description = "Create a thread, send the agent a small task, inspect the output file, and approve the result."
+++

In this walkthrough, you ask an agent to run a small Python test and write a report. You will inspect the report and decide whether to approve it.

For a software request, **Start building** lets you [launch an agent in a workspace](user-guide.md#start-building) with one prompt. This exercise uses **New agent** so you can specify which output file to keep before the first run.

You need access to a project and a configured model. Check with your operator if you only have a default local Compose installation. Its synthetic mode can verify the platform with a [CLI smoke test](getting-started.md).

## Create a thread

1. Open your project and select **Conversations** in the sidebar.
2. Select **New agent**. Choose **Software** for this exercise.
3. Keep **Project Agent** and the default model. If your installation requires a model, select **Start agent to choose a model** when prompted, then choose a model. Open **Advanced options** to select a different worker.
4. Expand **Keep specific output files** and enter `outputs/report.md`. Harbormaster can keep a copy of that file with this revision.
5. Select **Create thread**. The new thread opens with an empty message box. Sending your first message wakes the worker if needed.

![The new thread form with a work profile, worker, model, and outputs/report.md under Keep specific output files.](../../static/screenshots/new-thread.png)

## Send the task

Paste this message in the thread and select **Send**.

```text
Create a short test report at outputs/report.md. Include the test
command and the number of passing tests. First, write a Python function
that adds two numbers and run four tests using the standard library.
```

Expand a tool action to see the command or result. You can leave the thread while the agent runs. To return, open **Workspaces** and use **Find a workspace or thread**. In **Threads**, select **Chat** beside your task. Select **Stop task** to request cancellation.

Your messages and the agent's reply are private, with [audit access for project administrators](workspace-history.md). Teammates can review the task's shared outputs, including the report you keep with the revision. Put any instructions they need in the task description or a review comment.

![The Conversation view showing the user's task, tool activity, and the agent's reply. The Workspace button is beside Conversation.](../../static/screenshots/conversation.png)

## Inspect and approve the report

1. When the agent replies, open **Editor** and select **Run files**. For private worker files, open **Files** instead. On a phone, use the view menu to switch tabs.
2. Open **outputs/report.md**. Check that it names the command and reports the number of passing tests. Compare it with the tool activity in **Chat**.
3. If you want changes, send a follow-up message in the same thread. For example, ask for a test with negative numbers. The agent starts another run and can use files on the same worker.
4. When the output meets the request, open **Review**. For a local worktree review, select **Finish review**. Check the target branch and commit before you select **Approve**. For private worker files, select **Approve this revision** in **Task settings** to complete the task.
5. For an approved worktree, the controller selects **Integrate**. Confirm the displayed target branches, or select **Complete task** if the targets already contain the changes. The task moves to **Done**.

![The Workspace Files pane showing outputs/report.md, the test report preview, and Approve this revision.](../../static/screenshots/review.png)

## If you get stuck

| What you see | What to do |
| --- | --- |
| The model list is empty | Select a different configured worker or ask your operator which model is available. If your team uses personal subscriptions, [load your subscription on the worker](subscription-agents.md). |
| The worker cannot start | Open it in **Agents**, select **Check & start**, and read the failed check. |
| The run failed | Read the error in the thread. Select **Retry task** for a temporary failure or send corrected instructions. |
| The report is missing | Check the output path and ask the agent to write `outputs/report.md`. |
| A stopped thread prompts you to load its history | Select **Start worker to load history** if you need messages that are not already available. |

For a web or desktop project, [open an application preview](application-previews.md) to review the running app. For a planned task, see [how to track work on the project board](issue-board.md). See [Find a conversation](user-guide.md#find-a-conversation) to pin this thread or switch to a Design discussion.
