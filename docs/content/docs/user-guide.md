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
| **Design room** | Sketch with the team, discuss designs, publish project documentation, and review implementation tickets. |
| **Workspace** | Start a thread, give an agent instructions, and review its reply and files. |
| **Project files** | Browse project and task checkouts or save a file version for offline review. |
| **Datasets** | [Upload and preview CSV or Parquet files](data-science-workbench.md) for everyone in the project. |
| **Agents** | Start a thread with the Project Agent or manage execution environments. |
| **Settings** | Change project settings and, if you have permission, manage members. |

The bottom of the sidebar has **Projects** and **Connections**. Platform operators also see **Platform**, which opens the cross-project **Workers** tab. Use **Services** for diagnostics and **Network profiles** for worker network policies. Everyone can see the platform health summary in the upper-right corner.

## Dashboard terms

| Term | Meaning |
| --- | --- |
| Project Agent | The default agent for new threads, unassigned tasks and design requests. |
| Worker | The environment where the agent runs and stores its files. The API calls it a workspace. |
| Workspace | The project page where you open a thread and review the agent’s work. |
| Thread | A conversation that keeps your instructions, the agent’s replies, and revisions together. |
| Task | A unit of work you can plan, assign, and review on the project board. |

## Talk to an assistant

Use the microphone in a **Workspace** thread or the **Design room** message field. These share your voice settings. In Design room you can ask a question in **Conversation**, request a diagram change in **Whiteboard**, or dictate a document request in **Documentation**.

Tap the microphone once and allow microphone access if your browser asks. When the waveform appears, ask a question such as “Which decisions are still open?” You can begin speaking while the local dictation model loads.

Your words appear as you speak. When you pause at the end of a phrase, the assistant sends the message, including any text already in the field. Select the up arrow to send early or the crossed-out microphone to discard just the current dictation.

To review each message first, select the crossed-out microphone to stop listening, then turn off **Send after speaking** in **Voice settings**. Tap the microphone, then pause or select the check mark. Edit the text and select the up arrow or **Run task**.

As you speak, the bars follow your microphone level and settle when you go quiet. If the browser cannot provide audio levels, the bars stay still. A moving highlight replaces the waveform while the assistant is thinking. The microphone is off.

Select the speaker icon while the assistant is thinking to mute just that reply. Select the crossed-out speaker to unmute it. To stop playback, press **Esc** or select the speaker beside the reply. The task keeps running. To cancel the work itself in Workspace voice mode, select **Stop task** beside the task status at the top of the thread.

In a thread, you can also tap the microphone to interrupt and start your next question. When the assistant finishes, the microphone stays off until you tap it again. Close the voice controls to return to typing with your draft. Switching views, changing threads or hiding the tab also closes voice controls.

Open **Voice settings** on the left to try **Test voice**, change the voice and speed, or turn off **Read replies aloud**. Automatic playback only reads replies to requests you send from this tab while the controls are open. In Workspace, playback waits for the matching run to finish. Use the speaker beside a reply or task result to play it again.

Voice input requires HTTPS or localhost. Check with meeting participants before starting. If **Voice settings** says **English dictation runs on this device**, the dashboard loads a speech model when you first tap the microphone. The first transcript may take a few seconds to appear. Audio stays in the browser and dictation stops after a pause or one minute. Browsers with built-in recognition may use a remote speech service. Only the text you send is shared in the discussion.

Choose **Alba** or **Cori** in **Reply voice** to hear British English speech generated in your browser. Some installations also offer **Alan**. The [Alan model card](https://huggingface.co/rhasspy/piper-voices/blob/58a8b9408e89ae616f72cdef2df05ebce43aa58d/en/en_GB/alan/medium/MODEL_CARD) lists its dataset as all rights reserved and excludes commercial use. Select **Test voice** to hear your choice. You can also select **System voice** if your browser provides one. Choose a speed from **1×** to **1.5×**. The defaults are **Alba** and **1.15×**.

The dashboard remembers the voice, speed, **Send after speaking** and **Read replies aloud** settings for each signed-in user in this browser. Local operator access shares one set of preferences in the browser profile. Starting dictation with automatic playback enabled loads the selected local voice. The first load transfers about 75 MB from the dashboard. Switching to another local voice loads its 63 MB model.

If **Test voice** is silent, check the tab’s mute setting and your audio output device.

## Project documentation

Open **Design room** in the project sidebar and select **Documentation**. The shared design report opens in the project wiki. It appears in the sidebar under its title, or **Design plan** before it has a title. You can move it to a folder, reorder it and link to it like any other page. Switch to **Whiteboard** or **Conversation** and return to continue an open page draft.

Select **Collapse wiki sidebar** beside **Project wiki** to make more room for the editor. Folder, page and emoji icons stay visible. Hover over an icon or focus it with the keyboard to see its name and folder path. Select **Expand wiki sidebar** to show the labels again. Your browser remembers this setting on desktop.

Select the **Search pages** magnifying glass to find a page or folder. Press Escape to close search and restore the tree. Expand a folder to browse its pages. Select **Expand all folders** to open every level, then use the same button to **Collapse all folders**. On a small screen, select **Pages** to open the tree. Select a folder in the breadcrumb above a page to reveal it in the tree.

Right-click a folder and select **New folder** to add a subfolder directly in the tree. Right-click a page to create a folder beside it, or right-click empty space to create one at the top level. Type a name and press Enter to create the folder or Escape to cancel. On a touch screen, press and hold to open the menu. With a keyboard, use the arrow keys to navigate the tree and Shift+F10 to open the menu.

To choose a parent in a dialog, select **New folder** in the sidebar. Enter a name, choose the parent folder and select **Create folder**. Use a slash to create several levels at once, such as `Operations/Runbooks`. The folder appears immediately, even when empty. Open the **…** menu beside a folder to create a subfolder or remove an empty folder.

Right-click a folder and select **New page** to start a page there. To start a page at the top level, select **New page** in the sidebar toolbar. Give the page a title, write its Markdown, and select **Publish page**. Copy the page URL to share it with a teammate. Select **Edit page** to publish a new version.

The Markdown toolbar works the same way on wiki pages, design plans and task reports.

- Select **Insert table** and choose the number of columns and rows. You can use the arrow keys and Enter. The editor adds a header row and selects the first heading so you can type over it.
- Select **Insert image** to choose an image from **Project files** or upload a PNG, JPEG, GIF or WebP file up to 1 MiB. You can also paste an image into the editor. Check the preview, add alt text and select **Insert image**. New uploads go to `docs/images/` in shared **Project files** and stay there if you discard the draft.
- Images keep the file version you inserted. PDF and HTML exports include the images. Markdown downloads keep the project links. External images display as alt text.

To rename a published page or the design plan, click its title in the toolbar. You can also change **Page title** while editing the Markdown. The title and the first Markdown heading stay in sync. Select **Publish page** or **Save** to update the heading and page tree. The URL and file path stay the same, so existing links still open the page.

To bring a task report into the wiki, open the report, choose the version you want and select **Copy to wiki**. Review the draft and select **Publish page** to share it at the top level of the wiki. The copy is independent of the original report. Charts and tables still load from the originating worker.

To give a page an emoji, select **Add page icon** beside the title. Choose a preset or paste one emoji. On a published page, select the icon in the toolbar to change or remove it. The icon appears in the page tree and link picker. It leaves the title, file name and URL unchanged.

Drag a page between two pages to reorder it, onto a folder to move it inside, or onto **Drop at root** in the sidebar header to return it to the top level. You can also open the **…** menu beside a page and select **Move up**, **Move down** or **Move page**. **Move page** lets you choose both a folder and a position. Clear the search field before dragging.

Everyone on the project sees the same wiki layout. Harbormaster saves it in `docs/.harbormaster-wiki.json` in **Project files**. Moving a page in the wiki leaves its Markdown file and URL in place, so existing links keep working.

To remove a wiki page, open it and select the **Delete page** trash icon in the document toolbar. Confirm the page name to remove it from the wiki and the current project files. On the built-in **Design plan** page, **Delete design plan** clears the document so you can write a new plan.

The wiki shows Markdown files under `docs/` in **Project files**. For example, publishing **Recovery** in **Operations / Runbooks** creates `docs/Operations/Runbooks/Recovery.md`. **Link page** inserts a relative Markdown link from the folder where you started the page.

## Design together before implementation

1. Open **Design room** in the project sidebar. Share the page URL with project members to work on the same board. Use the links under **Design room** to switch between **Whiteboard**, **Conversation**, and **Documentation**. The message field sits below the board, conversation, and design document. Press Enter to send or Shift+Enter for a new line.
2. Describe what you want to design in the message field. The assistant chooses a diagram format for your question. You can also ask for a specific view, such as a sequence diagram or a C4 container diagram. Select a component to focus the conversation. To edit the Mermaid text directly, select **Edit source** beside **Notes**.
3. Review the preview and select **Publish diagram**. Other open rooms receive the shared revision. Independent line edits merge into open drafts. If edits overlap, compare the shared source before publishing yours.
4. Type your request in the message field. The Design room starts your personal Project Agent as needed and reuses your model choice when available. Use the model picker to change it. Use **Update whiteboard** to ask the assistant to revise the drawing. To convert the current board, name the format in your request. For example, “Show the components inside the review API as a C4 component diagram.”
5. Open **Conversation** to ask a question about the design. Open **Documentation** to read the shared plan with its diagrams.

In **Conversation**, select **New thread** to start a new discussion. The first message supplies its title. Use the pencil beside the title to rename it. To branch at an exchange, hover or focus the message and select **Fork from here**. Touch devices show the fork icon beside the speaker. The fork includes messages through that exchange and appears below its source in the thread list. On wide screens, **Hide thread panel** collapses the list to a rail of thread icons. Select an icon to open its conversation, or use **Show thread panel** to restore the names and search field. Drag the panel edge to resize it. On smaller screens, **Switch thread** opens the list in a drawer. Share a thread’s URL to bring a teammate into the discussion. Each thread has its own discussion and design brief. Diagrams and published documents are shared across the project.

Hover over a thread in the list to show its archive icon. With a keyboard, focus the thread and press Tab to reach the icon. On a touchscreen, tap the icon beside the thread. To restore a thread, choose **Archived threads** and select its restore icon. To delete the open thread, select **Delete current thread** below the expanded thread list. Deletion requires confirmation. Existing forks keep their inherited messages. Archiving or deleting **Main conversation** starts a fresh main conversation.

The original drawing is **Overview**. To keep several views of the same system, ask the assistant to add a separate diagram, or use **New diagram** to name a blank view and describe it in the message field. For example, ask “Keep the overview and add separate diagrams for the checkout sequence and the order data model.” Select a diagram name in the whiteboard toolbar to switch views. To rename the active diagram, select the pencil beside its name, enter the new name, and press Enter. Each teammate can look at a different diagram. Source edits, notes, and laser pointers belong to the selected diagram. The design conversation, brief, and tickets are shared across views.

To delete a diagram, select its tab and choose the **Delete diagram** trash icon beside the pencil. Confirm the diagram name to remove the drawing and its pinned notes. Documents that reference the drawing will show that the diagram is unavailable.

Your laser pointer and new notes share a personal color. Use the toolbar swatch to change it. The browser remembers your choice across diagrams and visits. Select **Laser** and hold down on the board to point in your color for everyone in the room. Release to clear the pointer. Use **Note** and click a component or an open spot to pin a sketch note. To draw the arrow yourself, drag from where you want the note to its target, then type your note. A note is saved as soon as you place it, even if you leave it blank. You can open it later from the board or the **Notes** sidebar. Text edits save automatically. Click outside or press Enter to finish, or use Shift+Enter for a new line. Drag a saved note or focus it and use the arrow keys to move its text. Drag the small circle on the arrowhead to point at a different component or an open spot. You can also focus the arrowhead and move it with the arrow keys. Select the color swatch in the whiteboard toolbar to choose a preset or adjust its hue. Choosing a color while editing a note also recolors that note for everyone. The **Notes** sidebar lists each saved note with its author and color. Select a note to open it on the board. Use **Notes** in the toolbar to hide or show the list. Notes stay on the board across reloads and are available to the assistant when you request a diagram update.

### Write a design document

While writing a design plan or wiki page, place the cursor where you want a figure. Select **Insert diagram** and choose a published whiteboard diagram or **Create diagram**. To create one, name the drawing, edit the Mermaid source and check the preview. **Create and insert** publishes the diagram to the shared whiteboard immediately and inserts its reference at the cursor. To paste the reference elsewhere, use its **Copy Markdown** button. The figure follows changes to the drawing and its title. The design plan lists the remaining drawings under **Architecture diagrams**, in whiteboard order. **Export** downloads a PDF or standalone HTML file with the drawings. The Markdown download includes their editable Mermaid source.

On an empty design plan, select **Draft from room** to draft a Markdown document using the shared brief, diagrams and discussion. To request a particular focus, use the message field. For example, ask “Explain how recovery works and how we’ll test it.” The draft opens for review. Select **Write** to edit it. Use the formatting tools above the document, then select **Preview** to review your changes or **Save** to share them. To request a revision to a saved document, describe the change in the message field.

Select **Write document** to start without a worker. The outline covers scope, architecture and data flows, decisions, security, operations, rollout, verification and open questions. Record what the team knows, what it plans to test, and what still needs a decision.

### Review an existing proposal

Older conversations can contain task proposals. Select **Reply** to discuss one or **Create task** to add it to the project plan. **Open task in Overview** takes you to the planned task. Its **Design source** links back to the proposal and the design plan.

## Plan a task

1. In **Overview**, select **Create task**.
2. Give the task a short title. In the description, say what you want and what you will check before accepting it.
3. Choose a work profile and save the task. Open it to set priority, assignees, or dependencies.
4. Select **Start work** when you are ready to assign the task to an agent. To give an agent work without creating a board task first, open **Workspace** and start a thread. [Run your first agent task](work-conversations.md)

For more space to read or edit the description, drag the left edge of **Task details**. You can also focus the divider and use the left and right arrow keys. Double-click the divider or press Enter to restore the default width.

Use the [task board guide](issue-board.md) to import existing repository issues or organise dependent tasks.

## Browse project repositories

Create a project with a name to start with one Git repository and an initial commit. For a project with separate service repositories, choose **Add repository** for each service during project creation. Give each repository a directory name. Enter an HTTPS clone URL to start from its default branch, or leave the URL empty to start with an initial commit.

Open **Project files** and expand the repository in **Explorer**. Select **Main checkout** or a task in the **Worktrees** sidebar to browse its current files. Select a commit in **Commits** to open its first changed file. Choose another file in the tree to see its diff against the first parent. Open **Commit graph** beside the **Commits** heading to trace the selected worktree’s parent and merge history. Select a commit to inspect its changed files, or use **Load older commits** to extend the graph. Use **Back to graph** to return to the selected commit with the loaded history in place. Select a worktree to return to working files. Use **Collapse Explorer** to give the preview more space and **Expand Explorer** to restore the sidebar.

Opening a file adds a tab. Select a tab to return to that file, or use its close button to remove it. With two or more files open, select **Compare** to read two files together. Use **Compare with file** to choose the second file. Tabs stay with their checkout, remote branch, or commit while you browse the project.

Checkout and linked repository files support reads and downloads up to 16 MiB. Markdown opens as a formatted document and SVG opens as an image. Choose **Source** to inspect the original text. Use **Previous** and **Next** to read long source files in sections. **Download** includes the complete contents.

Each task starts from the current main checkout commit in **every repository**. Each repository has its own `task/WORK_ID` branch. Workers that mount the project volume can resume all of those branches and their uncommitted edits. Earlier tasks that started in a worker's private directory continue to use that directory.

The worker terminal opens in `/project/main`. With multiple repositories, change into the service directory before running `git worktree list`.

### Approve thread changes

Open the thread’s **Review** tab. Scroll through the diffs or select a path in the file tree. Mark files **Viewed** to fold them and track your progress. Use **Discussion** to see all comments. Review includes changes from every project repository.

Select **Finish review** and then **Approve and complete task**. Harbormaster commits pending files and merges the thread’s commits into **Main checkout** before completing the task. You can enter a commit message or leave it blank. If all changes are already in Main, approval completes the task without creating another commit.

If a merge fails, the task stays open. Resolve the reported issue, refresh **Review**, and approve again. If another person controls the thread, they must merge pending changes before you approve. For threads that use private worker files, use **Open thread files** to inspect the output.

To recover work from a previously completed thread, open the thread under **Done**. In **Review**, select **Finish review** and then **Merge changes into Main**.

Open **Review options** (the three dots) for archive and discard actions. **Archive thread** hides the thread and keeps its files. To bring it back, open the archived thread and select **Restore thread** in **Review options**. To abandon a task with a project worktree, select **Discard work…**. Check the affected files and unmerged commits across all repositories, then select **Discard work and close task**. This restores edited files, removes new files, and closes the task without approval.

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

Every project has a **Project Agent**. Select **Agents → Workers → New thread** or start a task from **Overview**. Harbormaster creates the agent’s worker on first use and starts it when you send work or request the model list. **On demand** means the agent can start when needed. Opening the project or planning a task uses no worker capacity.

Each signed-in member gets a separate worker in each project. Your tasks reuse your running worker until it goes idle. The default idle timeout is one hour. If you use a subscription, choose your default account for each provider in **Connections → Agent subscriptions**.

Each task has its own checkout on project storage. The project also keeps instructions, screenshots, replies, change summaries and published artifacts. When you continue a saved task after a worker replacement or controller handoff, the Project Agent uses the current controller’s worker and the existing checkout. Live processes, native sessions and files outside the checkout stay with the original worker.

Older threads can still show the name of a deleted worker. Send your next message as usual. The Project Agent uses the saved conversation to continue on your worker. Files kept only on the deleted worker do not transfer. If you retry an older request, Harbormaster checks that its saved text matches the original before running it.

Use **Advanced options** to choose another model or a manually created worker. Single shared workspace installations still use one environment across projects and cannot use personal subscriptions.

1. Open **Agents**. Select a worker row to open its terminal, settings, or activity.
2. To start a stopped worker, select **Start** in the list or **Check & start** on the worker page. Resolve any failed readiness checks. Select **Start worker**. You can leave the page while the worker starts.
3. When the worker is ready, return to the task in **Workspace**. For interactive work, use [Open T3 or connect the desktop app](interactive-workspaces.md).

When a Kubernetes worker has a newer image available, select **Update available** in the worker list. Open **Update worker** to compare the installed and available images. Select **Update and start** for a stopped worker or **Update and restart** for a running worker. Finish active tasks and close worker terminals before restarting. The worker keeps its ID, files on its retained volume, and connection policy.

To apply future image updates on startup, open the worker’s **Settings** and select **Update this worker’s image automatically when it starts**. You can change this preference for each worker in your project.

![A worker startup check that passed, with the Start worker button available.](../../static/screenshots/worker-start.png)

To release capacity, finish or cancel active work and stop any running preview apps. Select **Stop** in the worker list or **Stop worker** on the worker page. The worker keeps its files and recorded history.

To act on several workers, select their checkboxes in the worker list. Choose **Start**, **Stop**, or **Delete** in the bar above the selected rows and review the workers before confirming.

### Set worker limits

Project administrators can open **Settings → General → Project worker limit**. Platform administrators can open **Platform → Workers → Global worker limit**. Enter the number of workers that can run or start at once before a warning appears, then select **Save limit**. Set the value to **0** to turn off that warning.

For example, if two workers are running and the project worker limit is two, starting a third shows a warning. You can still select **Start worker**. CPU, memory and storage availability can prevent a start even when warnings are off.

## Change a worker's network access

If the task needs a repository or another external service, ask your project administrator which [connection profile](architecture/security.md#workspace-connection-profiles) to use. In **Agents**, open the worker and select **Settings** to see the applied profile. Some changes require a stop and start.

## Invite someone to your project

If you can manage membership, open **Settings**, then **General**. Under **Project members**, select **Invite member**. Enter the person’s sign-in email and choose **Member** or **Administrator**. Select **Invite member** to save the invitation. Ask them to sign in with that address and select **Accept invitation** in **Projects**.

## Choose your next task

| I want to | Guide |
| --- | --- |
| Send instructions and approve an output | [Run your first agent task](work-conversations.md) |
| Inspect a website or desktop app | [Preview an application](application-previews.md) |
| Review files or send visual feedback | [Review a result](reviews.md) |
| Upload a CSV or build a report | [Analyze project data](data-science-workbench.md) |
| Open T3, copy a file, or branch a worker | [Work with an interactive worker](interactive-workspaces.md) |
| Find an old conversation or export it | [Read private history](workspace-history.md) |
