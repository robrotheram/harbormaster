+++
title = "Preview a website or desktop app"
+++

Open your thread in **Workspaces** and select **Preview**. If the thread has a **Workspace** tab, open **Preview** there. Select **Review** to return to the code.

## Open a website

1. In **Preview**, select **Web**.
2. If Harbormaster finds a running website inside the worker, select **Open detected app**.
3. If no server is running, select **Ask agent to run app**. Review the prepared message and select **Send**. Return to **Web** when the app is ready.
4. To [send visual feedback](reviews.md#send-visual-feedback), select **Markup**. Click or tap to place a pin, or drag a rectangle. Add a note for each change. Select a number to edit its note.

When you send your notes, the agent receives one annotated image and starts a new run. This replaces the current review. To discuss a change with teammates without starting a run, use **Discussion** in **Review**.

![The Web preview beside the thread, with Ask agent to run app and the preview options control.](../../static/screenshots/web-preview.png)

If your team gave you a start command, open **Preview options** and select **Preview settings**. Enter the worker-relative directory, the command, and the port, then select **Start preview**.

## Open a desktop app

1. Create a thread with the **Desktop App Development** work profile and a worker that supports desktop sessions.
2. In the thread’s **Workspace**, open **Preview**, then **Desktop**.
3. Select **Start worker desktop** if prompted. Ask the agent to launch the app or open it in the worker session.

## Recover or close a preview

Open **Preview options**, then **Application logs**, to see what the web app printed when it started. If you need help, use **Ask agent to debug**, check the prepared message, and send it.

To end a web app started in Harbormaster, select **Stop app** in **Preview settings**. Use **Disconnect preview** to close the forwarding for an app started outside preview management. If the worker restarts, start the app and reopen the preview.

See [review a result](reviews.md) to approve a revision or send more feedback.
