+++
title = "Get started in the dashboard"
description = "Open a project, find its tasks and workers, and start your first agent conversation."
+++

Use the dashboard to give an agent work and check what comes back. Start here if someone has given you a Harbormaster account. If you need to install the platform, use the [deployment guide](deployment.md).

## Open a project

1. Open the dashboard link from your operator or project administrator.
2. Sign in with the account they approved. If you received a project invitation, select **Accept invitation** on **Projects**.
3. Open the project you want to work in. If you have permission, use **New project** to start an empty one. When no projects exist, **Add sample project** lets you explore a task board without starting a worker.

![The Projects page with Getting started, New project, and Add sample project.](../../static/screenshots/projects.png)

If your project is missing, check that you signed in with the invited email address. Ask your project administrator to confirm your access.

## Find your way around

Everything you do with an agent belongs to a project. The project name in the sidebar tells you which project is open.

![The sample project's Overview with Workspace, Overview, Workers, and Settings in the sidebar and planned tasks in the main area.](../../static/screenshots/overview.png)

| Page | What you can do |
| --- | --- |
| **Overview** | Add tasks to the project plan, check progress, or open an existing task. |
| **Workspace** | Start a thread, give an agent instructions, and review its reply and files. |
| **Project files** | Browse project and task checkouts or save a file version for offline review. |
| **Workers** | See where agents run. Start or stop a worker and inspect its activity. |
| **Settings** | Change project settings and, if you have permission, manage members. |

The bottom of the sidebar has **Projects** and **Connections**. Platform operators also see **Platform**, which opens the cross-project **Workers** tab. Use **Services** for diagnostics and **Network profiles** for worker network policies. Everyone can see the platform health summary in the upper-right corner.

A **thread** keeps the messages and revisions for a piece of work. An **agent** executes your instructions. A **worker** is the environment where the agent runs and where its files live. The APIs also call this environment a workspace.

## Plan a task

1. In **Overview**, select **Create task**.
2. Give the task a short title. In the description, say what you want and what you will check before accepting it.
3. Choose a work profile and save the task. Open it to set priority, assignees, or dependencies.
4. Select **Start work** when you are ready to assign the task to an agent. To give an agent work without creating a board task first, open **Workspace** and start a thread. [Run your first agent task](work-conversations.md)

Use the [task board guide](issue-board.md) to import existing repository issues or organise dependent tasks.

## Browse project repositories

Create a project with a name to start with one Git repository and an initial commit. For a project with separate service repositories, choose **Add repository** for each service during project creation. Give each repository a directory name. Enter an HTTPS clone URL to start from its default branch, or leave the URL empty to start with an initial commit.

Open **Project files** and expand the repository in **Explorer**. Select **Main checkout** or a task in the **Worktrees** sidebar to browse its current files. Select a commit in **Commits** to open its first changed file. Choose another file in the tree to see its diff against the first parent. Open **Commit graph** beside the **Commits** heading to trace the selected worktree’s parent and merge history. Select a commit to inspect its changed files, or use **Load older commits** to extend the graph. Use **Back to graph** to return to the selected commit with the loaded history in place. Select a worktree to return to working files. Use **Collapse Explorer** to give the preview more space and **Expand Explorer** to restore the sidebar.

Opening a file adds a tab. Select a tab to return to that file, or use its close button to remove it. With two or more files open, select **Compare** to read two files together. Use **Compare with file** to choose the second file. Tabs stay with their checkout, remote branch, or commit while you browse the project.

Checkout and linked repository files support reads and downloads up to 16 MiB. Markdown opens as a formatted document and SVG opens as an image. Choose **Source** to inspect the original text. Use **Previous** and **Next** to read long source files in sections. **Download** includes the complete contents.

Each task starts from the current main checkout commit in **every repository**. Each repository has its own `task/WORK_ID` branch. Workers that mount the project volume can resume all of those branches and their uncommitted edits. Earlier tasks that started in a worker's private directory continue to use that directory.

The worker terminal opens in `/project/main`. With multiple repositories, change into the service directory before running `git worktree list`.

### Approve thread changes

Open the thread’s **Review** tab. For a task awaiting approval, select a changed file to inspect its diff. Review includes changes from every project repository.

Select **Approve and complete task**. Harbormaster commits pending files and merges the thread’s commits into **Main checkout** before completing the task. You can enter a commit message or leave it blank. If all changes are already in Main, approval completes the task without creating another commit.

If a merge fails, the task stays open. Resolve the reported issue, refresh **Review**, and approve again. If another person controls the thread, they must merge pending changes before you approve. For threads that use private worker files, use **Open thread files** to inspect the output.

To recover work from a previously completed thread, open the thread under **Done**. In **Review**, select **Merge changes into Main**.

**Archive thread** hides the thread and keeps its files. To bring it back, open the archived thread and select **Restore thread** in **Review**. To abandon a task with a project worktree, select **Discard work…**. Check the affected files and unmerged commits across all repositories, then select **Discard work and close task**. This restores edited files, removes new files, and closes the task without approval.

Use the pencil beside the thread title to rename it.

The thread controller can commit and merge. If Review lists conflicts, resolve them in the thread worktree and select **Refresh review**.

### Configure a remote

Open **Repository settings** in the Explorer header and select **Git remote**. A project administrator can set its **Origin URL**. To compare the main checkout with the remote's current default branch, choose **Check remote**. Enter a branch name to compare against another branch. The result includes the remote commit, check time, and numbers of commits ahead and behind.

Docker can initialize and browse local repositories on the project volume before a worker starts. An initial HTTPS clone and a live remote comparison use a project worker's approved network access. The clone URL must allow reads without interactive credentials. Kubernetes uses a project worker with the shared checkout claim mounted.

## Upload a project file

Open **Project files**. The **Main checkout** tree includes checkout files and project uploads. Select **Upload files** to choose files from your device, or drop them onto a repository or folder in the tree. Review the destination paths and select **Upload**. In a multi-repository project, the repository directory appears at the start of the destination path. Existing uploads without a repository directory appear under the first repository.

Each path appears once. When a checkout file and an upload share a path, open it and use **File source** to switch between **Checkout** and **Project upload**. Uploads retain their own versions in project storage. Use **New version** to replace an upload, or **Download** to read its saved bytes. Each upload can be up to 1 MiB. Git history shows changes committed in the repository.

## Browse committed Git files

Open **Project files**. A platform operator can use **Repository settings** → **Linked repositories** in the Explorer header to link an existing GitHub or GitLab connection with repository read access. Open the linked repository in **Explorer**, then browse its default branch or enter a branch name. Select a file to preview UTF-8 text or download files up to 16 MiB. The browser shows the commit used for the listing. If the branch moves, select **Browse branch** again.

With a remote text file open, select **Compare with checkout** and choose a local checkout to review changes at the same path.

Git browsing reads from the linked forge without starting a worker. Publish worker-local edits to an authorized Git remote before browsing them here.

## Manage a worker

Use an existing worker when you need its files or its configured agent. Use **Workers**, then **Create worker**, when you need a separate environment and have permission to create one.

1. Open **Workers**. Select a worker row to open its terminal, settings, or activity.
2. To start a stopped worker, select **Start** in the list or **Check & start** on the worker page. Resolve any failed readiness checks. Select **Start worker**. You can leave the page while the worker starts.
3. When the worker is ready, return to the task in **Workspace**. For interactive work, use [Open T3 or connect the desktop app](interactive-workspaces.md).

When a Kubernetes worker has a newer image available, select **Update available** in the worker list. Open **Update worker** to compare the installed and available images. Select **Update and start** for a stopped worker or **Update and restart** for a running worker. Finish active tasks and close worker terminals before restarting. The worker keeps its ID, files on its retained volume, and connection policy.

To apply future image updates on startup, open the worker’s **Settings** and select **Update this worker’s image automatically when it starts**. You can change this preference for each worker in your project.

![A worker startup check that passed, with the Start worker button available.](../../static/screenshots/worker-start.png)

To release capacity, finish or cancel active work and stop any running preview apps. Select **Stop** in the worker list or **Stop worker** on the worker page. The worker keeps its files and recorded history.

To act on several workers, select their checkboxes in the worker list. Choose **Start**, **Stop**, or **Delete** in the bar above the selected rows and review the workers before confirming.

## Change a worker's network access

If the task needs a repository or another external service, ask your project administrator which [connection profile](architecture/security.md#workspace-connection-profiles) to use. In **Workers**, open the worker and select **Settings** to see the applied profile. Some changes require a stop and start.

## Invite someone to your project

If you can manage membership, open **Settings**, then **General**. Under **Project members**, select **Invite member**. Enter the person’s sign-in email and choose **Member** or **Administrator**. Select **Invite member** to save the invitation. Ask them to sign in with that address and select **Accept invitation** in **Projects**.

## Choose your next task

| I want to | Guide |
| --- | --- |
| Send instructions and approve an output | [Run your first agent task](work-conversations.md) |
| Inspect a website or desktop app | [Preview an application](application-previews.md) |
| Review files or send visual feedback | [Review a result](reviews.md) |
| Upload a CSV or build a report | [Analyze data on a worker](data-science-workbench.md) |
| Open T3, copy a file, or branch a worker | [Work with an interactive worker](interactive-workspaces.md) |
| Find an old conversation or export it | [Read private history](workspace-history.md) |
