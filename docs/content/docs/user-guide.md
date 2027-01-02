+++
title = "Get started in the dashboard"
description = "Open a project, find its tasks and workers, and start your first agent conversation."
+++

Use the dashboard to give an agent work and check what comes back. Start here if someone has given you a Harbormaster account. If you need to install the platform, use the [deployment guide](deployment.md).

## Open a project

1. Open the dashboard link from your operator or project administrator.
2. Sign in with the account they approved. The dashboard opens on **Home**. If you received a project invitation, select **Accept invitation**.
3. Choose a project in **My projects** or open **Projects** for the full list. If you have permission, choose **New project** and select **Blank project** or **Import project**.

![The Projects page with Add sample project and New project.](../../static/screenshots/projects.png)

If your project is missing, check that you signed in with the invited email address. Ask your project administrator to confirm your access.

## Try London Weather

If your project list is empty, open **Projects** and select **Add sample project**. This creates London Weather in one step. The button disappears once you have a project.

The project opens in **Overview** with eight planned tasks. You can edit the tasks and inspect their dependencies without starting a worker. Creating the project adds no files or datasets.

For the first task, download the [Heathrow CSV](https://noaa-gsod-pds.s3.amazonaws.com/2022/03772099999.csv) and [St James Park CSV](https://noaa-gsod-pds.s3.amazonaws.com/2022/03770099999.csv) from NOAA. [Upload each file in Datasets](data-science-workbench.md#upload-and-explore-a-dataset).

## Export and import a project

Open the project you want to reuse. In **Settings → General**, choose **Export project** to download a JSON file. It includes the project name and the titles, descriptions, types, priorities and dependencies of named, unarchived tasks you can see. Review the descriptions for sensitive information before sharing the file.

Choose **New project → Import project**, select the JSON file and review the task list. You can change the name before choosing **Create project**. Each import creates a new project. All tasks start as unassigned and planned, including tasks that were complete in the source project. Files, repositories, credentials, conversations, feature briefs and run history stay in the original project.

The JSON file can contain up to 200 tasks and must be 1 MB or smaller. If a task depends on one outside the export, check the dependency and whether the other task is archived or missing a title. Export stops to preserve those links.

## Find your way around

Select **Harbormaster** at the top of the sidebar to return to **Home**. Select the project name below it to switch projects. In the collapsed sidebar, use the house icon for **Home** and the folder icon to switch projects. Switching keeps you in the same section of the new project. From a global page, it opens the project’s **Overview**.

![The sample project's Overview with planned tasks.](../../static/screenshots/overview.png)

| Page | What you can do |
| --- | --- |
| **Overview** | See which features need you, where services overlap, and what to test next. Switch to **Tasks** for individual work items. |
| **Conversations** | Find chats across workspaces and Design, see what needs your attention, or follow a feature. |
| **Workspaces** | Start building, resume recent work, or switch agents to chat, edit files and review changes. |
| **Documentation** | Write documentation, open diagram pages and embed designs in reports. |
| **Project files** | Browse project and task checkouts or save a file version for offline review. |
| **Datasets** | [Upload and preview CSV or Parquet files](data-science-workbench.md) for everyone in the project. |
| **Agents** | Start a thread with the Project Agent or manage execution environments. |
| **Settings** | Change project settings. Project administrators can manage members and audit conversations. |

The bottom of the sidebar has **Projects** and **Connections**. Platform operators also see **Platform**, which opens the cross-project **Workers** tab. Use **Services** for diagnostics and **Network profiles** for worker network policies. Everyone can see the platform health summary in the upper-right corner.

## Pick up your work on Home

When you belong to several projects, choose one from **All projects** to focus the dashboard on it. **Start building** opens that project directly. To see everything again, select **All projects**.

If your installation uses the assistant service, **Needs attention** puts pending reviews, failed runs you control and features awaiting your decision first. Select a row to open the review, files, thread or feature. Opening an action leaves the decision to you.

Drag the handle to reorder an action, select the handle to reveal move buttons, or focus it and press the up or down arrow key. Only your list changes. New actions appear at the end. Resolved actions disappear on refresh.

**Conversations** brings your agent chats and Design threads together across projects. Select a conversation to continue it, or use **New chat** to choose a project and start an agent chat or a design discussion. Pin a thread to keep it at the top. Pins also appear in the project’s conversation list.

Use the search icon to see more conversations and filter by **Agent chats**, **Design** or **Pinned**. Home shows saved titles, workspaces and task references when you sign in. Opening search also loads titles from the first message of your untitled agent chats. Archived threads stay in the project’s **Conversations** view.

**My work** shows your active work, assigned tasks and pending reviews, most recently updated first. Select a row to resume work or switch to **Done** to revisit finished items. Archived items stay off Home.

**My workspaces** groups your agents by workspace and shows how many are running. Select a workspace to see its agents. Use the pencil to give a workspace a private name. Until you name it, Home uses the work profile and a recent task reference to help you identify it.

**My projects** shows how many open items you have in each project. Select a project to open its overview or **Browse** to see the full project list.

### Ask about work in Matrix

Platform operators can configure a shared bot under **Connections → Matrix**. Enter the public HTTPS homeserver URL and the bot’s full Matrix ID. If the homeserver supports single sign-on, select **Sign in with Matrix** and sign in as the bot. This creates a dedicated Harbormaster device. Wait for **Encrypted sync connected**.

For manual setup, enter an access token for a fresh device and select **Connect bot**. A device already used by a chat app may have encryption keys that Harbormaster cannot access. If that happens, select **Sign in with Matrix** or supply a fresh device token under **Edit bot**. Changing the bot ID or homeserver disconnects everyone.

In an encrypted, invite-only chat with just the bot, ask **What tasks do we need to do?** The first time, open the private link in its reply. Check that the Matrix ID is yours and select **Connect this chat**. The bot answers your original question in Matrix. The link expires after ten minutes. Ask again if it expires.

- **What’s on the board?** lists open tasks across projects you can access.
- **Show tasks in Book Nook** narrows the list to one project.
- **What’s blocked?** or **What’s ready for review in Book Nook?** filters by work status. You can also ask about running, planned, failed or completed tasks.
- **Tell me about #3** shows the ticket description and work status when available.
- **Is it actually running?** checks the latest work record after a single result. The bot remembers the ticket for ten minutes. If several tasks match, include the number and project.
- **What needs my attention?** reads the items in **Needs attention** in the order you set.

To plan work, ask **Create a ticket for a data science report on a squirrel dataset**. If you have several projects, name the project in the request, for example **Create a ticket in Demo: Analyse squirrel sightings**. Review the project, title, type and description. Use Matrix’s **Reply** on the draft and send **yes** to create the planned task or **no** to discard it. Only the latest draft is valid for ten minutes. Creating a ticket does not start a worker.

For a new invitation or a phone that cannot reach your dashboard, open **Connections → Matrix → Start a new chat or use a code** on a computer that can reach it. Enter your full Matrix ID, select **Get link code**, invite the bot and send the displayed command in the encrypted chat. To revoke access, select **Disconnect Matrix**. Earlier messages remain in Matrix. The bot ignores group chats.

## Dashboard terms

| Term | Meaning |
| --- | --- |
| Feature | A customer outcome, acceptance example, owner and test history shared by one or more software tasks. |
| Candidate | The proposed combination of task worktrees and project Main commits prepared for testing. |
| Project Agent | The default agent for new threads, unassigned tasks and design requests. |
| Workspace | A private group of agent threads on one worker. Each agent has its own chat and checkout. |
| Worker | The environment where agents run. The runtime API calls a worker a workspace. |
| Thread | A conversation that keeps your instructions, the agent’s replies, and revisions together. |
| Task | A unit of work you can plan, assign, and review on the project board. |

## Start building

You can start without a feature or ticket.

1. In **Overview** or **Conversations**, select **Start building**. You can also open **Workspaces** in the sidebar.
2. Open the **Software** dropdown beside the agent name to choose a work profile. Tasks launched from a feature always use **Software**.
3. Select the model name to change the model or reasoning effort. Open the gear icon (**Advanced options**) to name the workspace, choose a worker or see its repositories.
4. Select **Create workspace**. The workspace opens in chat and defaults to **New workspace** if you left the name blank.
5. Send your first message in chat when you want the agent to start. You can choose a model before sending.

In the workspace view, **Software** opens a web preview, **Desktop App Development** opens the worker desktop and **Research / Data Science** opens **Analysis**. In a software workspace, use **Chat** to talk to the agent, **Editor** to [edit the task's files](#edit-a-task-worktree) and **Review** to discuss or approve a revision.

In **Files**, expand a folder and select a file to preview it. **Filter files** searches the full path and opens matching folders. If the same path appears in **Changed files** and **Workspace files**, choose **Changed files** for the recorded revision or **Workspace files** for the live copy.

To change tools on an existing thread, open **Task settings → Workspace profile**. Choose **Web**, **Desktop** or **Research**. The switch applies to this thread and its next run. It keeps the same files, chat, review history and feature links. Other agents in the workspace keep their own profiles. Only the controller can switch profiles. Wait for the run to finish and save any open file edits first.

If workspace creation fails after Harbormaster creates the thread, select **Retry creation** to reuse it. Select **Open draft** to check the thread first.

### Work with several agents

Open the workspace and select **Add agent** to start another thread on the same worker. Choose a model and work profile for each agent. Agents can use the same project datasets. Each thread keeps a separate checkout, so switch the model or workspace profile in the original thread to continue with its uncommitted edits. If the worker is busy, you can draft a request while the current run finishes.

To pass context to another agent, open the workspace overview and select **Hand off context** on the source thread. Choose a new agent or an existing conversation. Edit the text and select **Add to draft**. This appends the note to any unsent message. Review the draft and send it when you’re ready.

The expanded sidebar lists your named workspaces and standalone software threads across project pages. An archive icon marks archived threads. Opening one keeps it archived. Expand a workspace to switch agents. In a thread, select the ticket button beside the title to open **Task details**. Use the agent count in the drawer to switch agents. Save changes in **Editor** before switching to another task's files. Each chat keeps its own unsent draft in this tab. Select the workspace name or **Workspace overview** to see all its agents or [link a task to a feature](issue-board.md#link-a-workspace-task-to-a-feature).

**Workspaces** groups threads by workspace and lists standalone chats separately. Select a workspace name to open its overview. On each thread, select **Chat** to continue the conversation or **Review** to inspect changes awaiting review.

The list shows active and archived threads together by default. Archived threads appear last in each group. Select **Active** or **Archived** to narrow the list, or **All** to see both. Use **Find a workspace or thread** to search within the selected filter by name, task number, profile, agent, feature or service.

To group an active chat with a project checkout, select **Add existing chat** in **Workspaces**. Choose a chat and a new workspace or an existing one on the same worker. The chat keeps its checkout. Adding it to a workspace does not start a run. Chats that use a worker's own files stay separate.

Your workspace name and chats stay private. The team can review task outputs. Project administrators can audit recorded messages.

## Find a conversation

Start with **Conversations** on **Home** to find your chats across projects. Open **Conversations** in the project sidebar for archives, unsent drafts and grouping by feature. Opening a software conversation takes you to **Chat** with that agent in **Workspaces**. Select **New agent** to choose a work profile and retained files, or **New design** to discuss a design.

**Activity** starts with **Needs your attention** when you have a decision or a problem to investigate. Select **Review changes** to inspect a revision or **Test the example** to open the feature for testing. A review assigned to you can appear here even when a teammate controls the task. The link opens their shared outputs.

**Running** shows your active runs. A task marked **Ready to start** has no agent running yet. **Waiting for capacity** means the dispatcher will retry automatically. Open **Task settings → Task and run details** to check the task number, worker and model before sending a follow-up. If the next message will use another worker, the thread shows **Next message goes to** above the composer.

### Follow a feature

Select **By feature** to see related work across services. For example, expand **Guest checkout** to see the Orders and Payments tasks together. The running count includes linked tasks from teammates. If some belong to others, the heading also shows how many are yours.

1. Select **Private chat** in the feature heading, on the feature page, or in the brief under **Task details**. This opens your own Design conversation for that feature. You can also reopen it from the thread list.
2. Ask about the architecture or what needs testing. Suggested questions fill the message box so you can edit them before sending. The assistant uses the shared brief, your responsibilities and current task statuses. It cannot dispatch work or accept changes.
3. Select **Linked tasks** to continue in **Your chat**, inspect **Shared outputs**, or open **Task details** for planned work. Send directions to each agent in its own thread.
4. Select **Open feature** to record a shared decision, test result or acceptance.

Reopening an archived feature chat keeps it archived until you select **Restore**. After deletion, **Private chat** starts a new conversation. A fork keeps earlier exchanges through the fork point and continues as a separate Design discussion.

### Find a thread again

- Search by feature, service, contract, title, task number, workspace or agent. Search includes titles derived from the first message and skips the rest of the transcript. If the dashboard cannot load a title, select **Retry titles**.
- Choose **Needs attention** for actions assigned to you. Under **All workspaces**, select a named workspace or a worker. The **Design** filter includes feature chats and forks.
- Select **Pin thread** to keep it in **Pinned** in Activity. An urgent pinned thread stays in **Needs your attention** until you resolve it. In **By feature**, pinned threads stay with their feature.
- Select **Archived** to find older threads. Use **Show more threads** to see more matches or **Clear filters** to reset the list.
- Select **Unsent drafts** to find text you started in another thread. The tab keeps unsent messages in memory as you switch threads. Copy important drafts before you reload, close the tab, switch projects, or sign out.

### Choose what to share

Your instructions, agent replies, and Design discussions are private. Project administrators can read recorded messages in [Settings under Audit](workspace-history.md#audit-a-project). A thread link gives another member no extra access.

Use **Overview** to find a teammate's task. Open **Outputs** to inspect shared files or **Review** to inspect worktree changes and discuss them with the team. Put decisions the team needs in the task description, a review comment, or a published design document. Check the text for private details before you share it.

## Talk to an assistant

Use the microphone in an agent thread or a private Design conversation. In **Documentation**, select **Draft with AI** on the design plan or **Edit with AI** on a diagram to dictate a request. They share your voice settings.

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

Select **Documentation** in the project sidebar to open the shared design plan. The **Pages** panel lists it under its title, or **Design plan** before it has a title. You can move it to a folder, reorder it and link to it like any other page.

Documents and diagrams share the same **Pages** tree. Select a diagram in the tree to open it as a standalone page. Use the tree to switch pages or your browser’s Back button to return to the previous page. Your draft stays open while you work on the diagram.

Select **Collapse wiki sidebar** beside **Pages** to make more room for the editor. Folder, page and emoji icons stay visible. Hover over an icon or focus it with the keyboard to see its name and folder path. Select **Expand wiki sidebar** to show the labels again. Your browser remembers this setting on desktop.

Select the **Search pages** magnifying glass to find a page, folder or diagram. Press Escape to close search and restore the tree. Expand a folder to browse its pages. Select **Expand all folders** to open every level, then use the same button to **Collapse all folders**. On a small screen, select **Pages** to open the tree. Select a folder in the breadcrumb above a page to reveal it in the tree.

Right-click a folder and select **New folder** to add a subfolder directly in the tree. Right-click a page to create a folder beside it, or right-click empty space to create one at the top level. Type a name and press Enter to create the folder or Escape to cancel. On a touch screen, press and hold to open the menu. With a keyboard, use the arrow keys to navigate the tree and Shift+F10 to open the menu.

To choose a parent in a dialog, open **New** in the sidebar and select **New folder**. Enter a name, choose the parent folder and select **Create folder**. Use a slash to create several levels at once, such as `Operations/Runbooks`. The folder appears immediately, even when empty. Open the **…** menu beside a folder to create a subfolder or remove an empty folder.

Right-click a folder and select **New page** to start a page there. To start a page at the top level, open **New** in the sidebar and select **New page**. Give the page a title, write its Markdown, and select **Publish page**. Copy the page URL to share it with a teammate. Select **Edit page** to publish a new version.

The Markdown toolbar works the same way on wiki pages, design plans and task reports.

- Select **Insert table** and choose the number of columns and rows. You can use the arrow keys and Enter. The editor adds a header row and selects the first heading so you can type over it.
- Select **Insert image** to choose an image from **Project files** or upload a PNG, JPEG, GIF or WebP file up to 1 MiB. You can also paste an image into the editor. Check the preview, add alt text and select **Insert image**. New uploads go to `docs/images/` in shared **Project files** and stay there if you discard the draft.
- Images keep the file version you inserted. PDF and HTML exports include the images. Markdown downloads keep the project links. External images display as alt text.

To rename a published page or the design plan, click its title in the toolbar. You can also change **Page title** while editing the Markdown. The title and the first Markdown heading stay in sync. Select **Publish page** or **Save** to update the heading and page tree. The URL and file path stay the same, so existing links still open the page.

To bring a task report into the wiki, open the report, choose the version you want and select **Export → Copy to wiki**. Review the draft and select **Publish page** to share it at the top level of the wiki. The copy is independent of the original report. Charts and tables still load from the originating worker.

To give a page an emoji, select **Add page icon** beside the title. Choose a preset or paste one emoji. On a published page, select the icon in the toolbar to change or remove it. The icon appears in the page tree and link picker. It leaves the title, file name and URL unchanged.

Drag a document or diagram between two pages to reorder it, onto a folder to move it inside, or onto **Drop at root** in the sidebar header to return it to the top level. You can also open the **…** menu beside a page and select **Move up**, **Move down** or **Move page**. **Move page** lets you choose both a folder and a position. Clear the search field before dragging.

Everyone on the project sees the same wiki layout. Harbormaster saves it in `docs/.harbormaster-wiki.json` in **Project files**. Moving a document or diagram changes its position in the tree. Existing links and embedded diagrams keep working.

To remove a wiki page, open it and select the **Delete page** trash icon in the document toolbar. Confirm the page name to remove it from the wiki and the current project files. On the built-in **Design plan** page, **Delete design plan** clears the document so you can write a new plan.

The wiki shows Markdown files under `docs/` in **Project files**. For example, publishing **Recovery** in **Operations / Runbooks** creates `docs/Operations/Runbooks/Recovery.md`. Use **Link page** to link to a document or diagram. To display a diagram inside the document, use **Insert diagram**.

### Link and embed wiki notes

Type `[[Recovery]]` to link to a published page by filename, title, or alias. Use a folder path such as `[[Operations/Recovery]]` when several pages have the same name. The reader leaves ambiguous links as text. Existing Markdown links still work.

| Markdown | Reader behavior |
| --- | --- |
| `[[Recovery#Restore service\|Restart]]` | Open the **Restore service** heading under the label **Restart**. |
| `[[#Checklist]]` | Jump to a heading in the same note. |
| `![[Recovery]]` | Show the published note inline. |
| `![[Recovery#Restore service]]` | Show only that section. |
| `![[images/map.png\|320]]` | Display a project image under `docs/images/` at 320 pixels wide. |

At the bottom of a note, **Linked pages** lists other published notes that point to it. Select a tag to find matching pages. **Search pages** matches aliases and nested tags such as `#ops/production`.

Put YAML properties at the very start of a note. The editor keeps the properties when you rename the page. This example also includes a warning callout.

```markdown
---
aliases: [Runbook, DR]
tags: [ops/production]
---
# Recovery

> [!warning] Before you begin
> Check the latest backup.
```

Use a fenced `mermaid` block to draw a diagram inside a note. If the reader cannot render the diagram, it displays the source. Use **Insert diagram** to reference a shared drawing.

### Download documentation for Obsidian

1. In **Documentation**, select **Export documentation** beside **New** in the **Pages** toolbar.
2. Choose **Entire wiki** or **Current page**. Select **Download ZIP**.
3. If Harbormaster lists missing content or reports a change during export, review the warnings. Choose **Retry** to refresh the export or **Download anyway** to keep this copy.
4. Extract the ZIP and open the extracted folder as a vault in Obsidian.

Start with `Home.md` in a full vault. It lists the pages in sidebar order with their folders and icons. If a page already uses that name, the export gives that page a numbered filename and updates its links.

Each exported note has a stable `harbormaster_id` and a separate `harbormaster_version` in its YAML properties. Publishing changes the version. Renaming the page or moving it in the sidebar keeps its ID. Deleting a Markdown page and creating a new one at the same path gives the new page a different ID.

The ZIP contains published content. Save any edits you want to include before exporting. **Entire wiki** follows the sidebar folders and includes the published design plan and diagrams. **Current page** includes embedded content and leaves other linked pages out. The export skips hidden files and folders.

Images keep the version you inserted. Diagrams use Mermaid. Charts and maps become static images, and tables contain the displayed rows. Open the ZIP only on a device where you can store these project results. Exports can contain up to 128 MiB before compression. Changes you make in Obsidian stay local.

## Design together before implementation

1. In **Documentation**, open **New** and select **New diagram**. To create it in a folder, select **New diagram** from the folder’s **…** menu instead. Enter a name and select **Create diagram**. Each diagram has its own URL you can share with teammates.
2. Select **Edit source** beside **Notes** to write Mermaid. Review the preview and select **Publish diagram**. Independent line edits merge into open drafts. If edits overlap, compare the shared source before publishing yours.
3. To ask your Project Agent for a change, select **Edit with AI**. Select a component to focus the request. Describe the change and select **Update whiteboard**. You can name a format, such as a sequence diagram or a C4 component diagram. Your agent starts as needed and reuses your model choice when available.
4. To discuss the design privately, open **Conversations** from **Home** or the project sidebar. Open **Documentation** from a Design conversation to use that thread's brief when drafting the plan.

Select **New design** in **Conversations** to start a separate design brief. The first message supplies its title. Use the pencil beside the title to rename it. To branch at an exchange, select **Fork from here** beside the message. The fork inherits your messages through that exchange. Look for **Fork of** in the thread list.

Each person has their own **Main conversation**. Your design brief, exchanges, and proposals stay in your thread. The team sees changes to shared diagrams, notes, published documents, and tasks you create.

With a Design conversation open, hover over a Design thread in the list to show its archive icon. With a keyboard, focus the thread and press Tab to reach the icon. On a touchscreen, tap the icon beside the thread. To restore a thread, filter the list to archived threads and select **Restore thread**. To delete the open thread, select **Delete current thread** below the expanded thread list. Deletion requires confirmation. Existing forks keep their inherited messages. Archiving or deleting **Main conversation** gives you a fresh main conversation. If you archive a pinned main conversation, the pin stays with the archived thread.

The original drawing is **Overview**. To compare different views of a system, each teammate can open a different diagram in **Pages**. Source edits, notes and laser pointers belong to the selected diagram. To rename it, select the pencil beside its name, enter the new name and press Enter.

To remove a diagram and its pinned notes, select **Delete diagram** beside its name and confirm. Documents that reference the drawing will show that the diagram is unavailable.

Your laser pointer and new notes share a personal color. Use the toolbar swatch to change it. The browser remembers your choice across diagrams and visits. Select **Laser** and hold down on the board to point in your color for everyone in the room. Release to clear the pointer. Use **Note** and click a component or an open spot to pin a sketch note. To draw the arrow yourself, drag from where you want the note to its target, then type your note. A note is saved as soon as you place it, even if you leave it blank. You can open it later from the board or the **Notes** sidebar. Text edits save automatically. Click outside or press Enter to finish, or use Shift+Enter for a new line. Drag a saved note or focus it and use the arrow keys to move its text. Drag the small circle on the arrowhead to point at a different component or an open spot. You can also focus the arrowhead and move it with the arrow keys. Select the color swatch in the whiteboard toolbar to choose a preset or adjust its hue. Choosing a color while editing a note also recolors that note for everyone. The **Notes** sidebar lists each saved note with its author and color. Select a note to open it on the board. Use **Notes** in the toolbar to hide or show the list. Notes stay on the board across reloads and are available to the assistant when you request a diagram update.

### Write a design document

While writing a design plan or wiki page, place the cursor where you want a figure. Select **Insert diagram** and choose a published design, or select **Create diagram**. Name the drawing, edit the Mermaid source and check the preview. **Create and insert** immediately publishes a shared diagram page and inserts a reference at the cursor.

In a document or its preview, select the pencil beside a diagram to edit its source in place. **Publish diagram** updates every document that uses it. The arrow opens the full diagram page with its notes and editing tools. Select **Back to document** to return to the document you opened it from. Reports and exports include only the figures you insert. **Export** downloads a PDF or standalone HTML file with the drawings. The Markdown download includes their editable Mermaid source.

Select **Draft with AI** on the design plan and describe what you want to cover or revise. For example, ask “Explain how recovery works and how we’ll test it.” When you already have a brief, discussion or diagrams, **Draft from project** can generate an initial draft from that context. Review the draft, select **Write** to edit it and use **Preview** to review your changes. Select **Save** to share them.

Select **Write document** to start without a worker. The outline covers scope, architecture and data flows, decisions, security, operations, rollout, verification and open questions. Record what the team knows, what it plans to test, and what still needs a decision.

### Review an existing proposal

Open a proposal in your design thread and select **Reply** to discuss it privately. Check the title and description before you select **Create task**. The team can then read the planned task in **Overview**. The **Design source** link back to your private proposal appears only for you.

## Deliver a feature

Opening a project takes you to **Overview**. Choose **New feature** to describe the outcome and the example that would convince you it works. From a published design plan, **Start feature** opens the same form with a copy of the selected passage when it matches the saved Markdown, or the whole plan. Check the attached text and revision before saving. To attach or update a plan on an existing feature, select **Edit brief**, expand **Published design** and select **Use this design**. Saving keeps the previous version in **Previous briefs**.

Open the feature and select **Start building** to start an agent with the brief. Use **Add task** to plan work for another controller or a later start. A task can change several services. To test the combined work, select **Ready to test** in the feature. See [Plan and test a feature](issue-board.md#plan-and-test-a-feature) for the steps from assignment to release.

## Plan a task

1. In **Overview**, switch to **Tasks** if the project has features. Select **Create task**.
2. Give the task a short title. In the description, say what you want and what you will check before accepting it.
3. Choose a work profile and save the task. Open it to set priority, assignees, or dependencies.
4. Select **Start work** when you are ready to assign the task to an agent. To give an agent work directly, open **Conversations** and select **New agent**. See [Run your first agent task](work-conversations.md).

For more space to read or edit the description, drag the left edge of **Task details**. You can also focus the divider and use the left and right arrow keys. Double-click the divider or press Enter to restore the default width.

Use the [task board guide](issue-board.md) to import existing repository issues or organise dependent tasks.

## Browse project repositories

Create a project with a name to start with one Git repository and an initial commit. For a project with separate service repositories, choose **Add repository** for each service during project creation. Give each repository a directory name. Enter an HTTPS clone URL to start from its default branch, or leave the URL empty to start with an initial commit.

Open **Project files** and expand the repository in **Explorer**. Select **Main checkout** or a task in the **Worktrees** sidebar to browse its current files. Select a commit in **Commits** to open its first changed file. Choose another file in the tree to see its diff against the first parent. Open **Commit graph** beside the **Commits** heading to trace the selected worktree’s parent and merge history. Select a commit to inspect its changed files, or use **Load older commits** to extend the graph. Use **Back to graph** to return to the selected commit with the loaded history in place. Select a worktree to return to working files. Use **Collapse Explorer** to give the preview more space and **Expand Explorer** to restore the sidebar.

Opening a file adds a tab. Select a tab to return to that file, or use its close button to remove it. With two or more files open, select **Compare** to read two files together. Use **Compare with file** to choose the second file. Tabs stay with their checkout, remote branch, or commit while you browse the project.

Checkout and linked repository files support reads and downloads up to 16 MiB. Markdown opens as a formatted document and SVG opens as an image. Choose **Source** to inspect the original text. Use **Previous** and **Next** to read long source files in sections. **Download** includes the complete contents.

Each task starts from the [selected target branch](issue-board.md#choose-where-to-review-and-merge) in each repository. By default, it uses the current commit of the shared checkout. Each repository has its own `task/WORK_ID` branch. Workers that mount the project volume can resume all of those branches and their uncommitted edits. Earlier tasks that started in a worker's private directory continue to use that directory.

To correct an existing file in **Project files**, open **Checkout files** from the feature. Choose a UTF-8 text file up to 1 MiB and select **Edit file**. Select **Save to worktree** to apply the correction. The same [permissions and review rules](#edit-a-task-worktree) apply in the thread's **Editor**.

The ordinary worker terminal opens in `/project/main`. If you control an idle task and have terminal access, choose **Open terminal to commit or push** in **Finish review** to start in the task checkout. The shell can reach the rest of the mounted project. Confirm the directory and branch before running a command.

### Edit a task worktree

Open the software thread in **Workspaces** and select **Editor**. You can change files if you control the task and are viewing its latest attempt in **Awaiting review** or **Changes requested**. Pinned revisions are read-only. Threads that use private worker files keep the **Files** tab.

Use HTTPS or localhost so your browser can verify the original file before an edit or deletion.

- To edit a file, expand its folder in the tree and select the file. Make your changes in the editor.
- To create a file, select **New file**. Enter a path relative to the worktree, such as `src/components/Badge.tsx`. Saving creates any missing folders.
- To delete a file, select it in the tree and choose **Delete file**. Check the path before you confirm. You can delete regular files up to 16 MiB, including binary files.

For new or edited files, select **Save** or press Ctrl+S on Windows and Linux or Command+S on macOS. The editor accepts UTF-8 text up to 1 MiB. If the file changed since you opened it, copy your draft before reloading and compare it with the latest contents.

Saving or deleting changes the task worktree without starting an agent run. Harbormaster clears any approval and returns the same attempt to review. Open **Review** to check the diff. If a linked feature was in testing or accepted, it returns to **Building**. Earlier test results apply only to the previous revision.

Use **Run files** to inspect changes and outputs recorded for a run. On older threads, the original worker may have no recorded owner. If **Workspace files** says live files are unavailable, open **Changed files** or **Saved files** to review any copies the run kept.

### Approve thread changes

Open **Review** to see **AI review** for a changed worktree. Check the summary, merge risk and security findings. Select a path under **Files to inspect** to jump to the code, or select **Full diff** to browse all changes.

Select **Ticket** beside the title. [The ticket drawer](reviews.md#choose-where-to-start) shows the shared description, linked feature and any linked GitHub or GitLab CI checks. Select the file under **Review next** to jump to a suggested change. For your own run, compare **Agent reply** with **Your request**. Both stay private.

In **Full diff**, select **Suggested** at the bottom of the file sidebar when available. Each suggestion includes a rating and a short reason. Clear **Show priority ratings** in **Task settings** to hide the numbers. Return to **AI review** to see Trivy findings across the revision in the [Security card](reviews.md#inspect-security-findings). New Critical findings and suspected secrets show warnings and leave approval available. **Viewed** tracks your progress in the current list. Choose **All files** to return to the full diff. You can approve the whole revision with any number of files marked **Viewed**, including zero.

In **AI review** or **Suggested**, you can [ask an agent for a second opinion](reviews.md#ask-an-agent-for-a-second-opinion) on up to three selected changes if you can start tasks. Open **Preview** and select **Web** to test the app. As the controller, use **Markup** to [send private notes to the agent](reviews.md#send-visual-feedback). Sending starts a new run and supersedes the current review.

Select the speech bubble beside a file to open its threads in **Discussion**. Select **Show all discussions** beside the file name to clear the filter. Team comments leave the agent idle. Mark a comment **Block integration** if the change must wait for a response.

You can [commit and push a task branch](reviews.md#publish-a-task-branch) before integration using the worker's Git credentials. Harbormaster shows linked CI results for information. It leaves remote push and merge decisions to the repository and never pushes automatically.

With **Local review**, select **Finish review**. For a **Local and reversible** feature in **Building** with no named tester, you can proceed directly. If the feature has an active test, a named tester, or shared or critical risk, [complete the feature test](issue-board.md#try-the-combined-result) before approval.

Check each target branch and commit before you select **Approve**. The controller can then select **Integrate** and confirm the displayed local targets, or select **Complete task** when no changes remain. With **GitHub or GitLab review**, open the linked request to review and merge. See [Review a task](reviews.md#decide-the-revision).

In **Task settings**, select **Archive thread** to move the thread out of the active list and keep its files and sidebar shortcut. To bring it back, open the archived thread and select **Restore thread** in **Task settings**.

To abandon a task with a project worktree, open **Task settings** in **Review** and select **Discard work…**. Check the affected files and unmerged commits across all repositories before you select **Discard work and close task**. This restores edited files, removes new files, and closes the task without approval.

Use the pencil beside the thread title to rename it.

If **Review** lists conflicts, resolve them in the thread worktree. In **Task settings**, select **Refresh review**.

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

Every project has a **Project Agent**. Open **Conversations** and select **New agent** or start a task from **Overview**. Harbormaster creates the agent’s worker on first use and starts it when you send work or request the model list. **On demand** means the agent can start when needed. Opening the project or planning a task uses no worker capacity.

Each signed-in member gets a separate worker in each project. Your tasks reuse your running worker until it goes idle. The default idle timeout is one hour. If you use a subscription, choose your default account for each provider in **Connections → Agent subscriptions**.

If a personal worker start would exceed CPU or memory limits, Harbormaster can stop one idle personal worker in the same project early and retry the start once. Every open review on that worker must be saved in project storage and readable independently. Active work, terminals, retained previews and workers with idle stopping disabled are protected. The workspace history records the early stop. You can continue reviewing saved changes and start the worker again when you need it.

For tasks with a project worktree, the team can inspect the checkout, change summaries, and published artifacts. If you [hand control to a teammate](reviews.md#hand-a-task-to-another-controller), they continue on their own worker with the same checkout and a fresh private conversation. Live processes, native sessions, and files outside the checkout stay on the original worker.

Older threads can still show the name of a deleted worker. Send your next message as usual. The Project Agent uses the saved conversation to continue on your worker. Files kept only on the deleted worker do not transfer. If you retry an older request, Harbormaster checks that its saved text matches the original before running it.

Use **Advanced options** to choose another model or a worker you created. Single shared workspace installations still use one environment across projects and cannot use personal subscriptions.

1. Open **Agents** and select your worker to see its settings and activity. Project administrators can also open a terminal on their own workers.
2. To start a stopped worker, select **Start** in the list or **Check & start** on the worker page. Resolve any failed readiness checks. Select **Start worker**. You can leave the page while the worker starts.
3. When the worker is ready, return to the task in **Conversations**. For interactive work, use [Open T3 or connect the desktop app](interactive-workspaces.md).

When a Kubernetes worker has a newer image available, select **Update available** in the worker list. Open **Update worker** to compare the installed and available images. Select **Update and start** for a stopped worker or **Update and restart** for a running worker. Finish active tasks and close worker terminals before restarting. The worker keeps its ID, files on its retained volume, and connection policy.

To apply future image updates on startup, open the worker’s **Settings** and select **Update this worker’s image automatically when it starts**. You can change this preference for each worker in your project.

![A worker startup check that passed, with the Start worker button available.](../../static/screenshots/worker-start.png)

To release capacity, finish or cancel active work and stop any running preview apps. Select **Stop** in the worker list or **Stop worker** on the worker page. The worker keeps its files and recorded history.

To act on several workers, select their checkboxes in the worker list. Choose **Start**, **Stop**, or **Delete** in the bar above the selected rows and review the workers before confirming.

### Set worker limits

Project administrators can open **Settings → General → Project worker limit**. Platform administrators can open **Platform → Workers → Global worker limit**. Enter the number of workers that can run or start at once before a warning appears, then select **Save limit**. Set the value to **0** to turn off that warning.

For example, if two workers are running and the project worker limit is two, starting a third shows a warning. You can still select **Start worker**. CPU, memory and storage availability can prevent a start even when warnings are off.

## Change a worker's network access

Workers start with external connections blocked. In **Agents**, open the worker and go to **Settings → General → Network access**. Under **Global connection profiles**, select one or more allowlists. Every agent on the worker shares this access. You can also select profiles when creating or branching a worker.

For example, select **Development allowlist** for GitHub and public package registries. If your project also needs a public package mirror, ask a platform operator to add a separate allowlist under **Platform → Network profiles**. Select both profiles, expand the allowed destinations to review the combined list, then select **Save settings**.

A worker can use up to 32 allowlists with 120 distinct destinations in total. Each profile can contain up to 64 entries. If you remove a profile, destinations in another selected profile stay allowed. **Blocked** and **Fully open** each replace the entire selection. Only platform administrators can select **Fully open**. Stop the worker before switching into or out of that mode.

If a [connection profile](architecture/security.md#workspace-connection-profiles) changes, save settings or reopen the worker to apply the latest versions. If the profiles can no longer be combined, remove the incompatible profile before starting the worker.

## Invite someone to your project

If you can manage membership, open **Settings → Members** and select **Invite member**. Enter the person’s sign-in email and choose **Member** or **Administrator**. Select **Invite member** to save the invitation. Select **Copy project link** to share the project address. Ask them to sign in with that email and select **Accept invitation** on the project link or in **Projects**. The link gives no access by itself.

## Choose your next task

| I want to | Guide |
| --- | --- |
| Send instructions and approve an output | [Run your first agent task](work-conversations.md) |
| Inspect a website or desktop app | [Preview an application](application-previews.md) |
| Review files or send visual feedback | [Review a result](reviews.md) |
| Upload a CSV or build a report | [Analyze project data](data-science-workbench.md) |
| Open T3, copy a file, or branch a worker | [Work with an interactive worker](interactive-workspaces.md) |
| Find an old conversation or export it | [Read private history](workspace-history.md) |
