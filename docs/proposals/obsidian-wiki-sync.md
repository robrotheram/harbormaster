# Import and export wiki pages and Obsidian vaults

**Proposal for the first release.** A teammate can download a page or the published wiki, edit it in Obsidian, and bring selected changes back. Images, diagrams, and report results should remain readable offline. If two people edit the same page, each can see what changed before publishing.

Transfers start in the dashboard and use the signed-in member's project permissions. Continuous sync, device pairing, a desktop client, and an Obsidian plugin are outside this release.

## What works today?

The audit covers the current dashboard and project file API. The last column lists work for the first release.

| Capability | Current behavior | Missing for a round trip |
| --- | --- | --- |
| Single page | The [Export menu](../../dashboard/src/features/analysis/report-preview.tsx) offers Markdown, HTML, and PDF. [Project files](../../dashboard/src/features/project-files/upload-files.tsx) can upload Markdown under `docs/`. | Direct wiki import, a page with its assets, and a preview before updating an existing page. |
| Whole vault | The [wiki tree](../../dashboard/src/features/project-wiki/wiki-tree.ts) finds `.md` and `.markdown` files. A separate layout holds folder placement, order, titles, and icons. | ZIP import and export, a path map, and handling for the design plan and diagrams stored outside Project files. |
| Markdown | The [reader](../../dashboard/rendering/report-content.tsx) handles GitHub Flavored Markdown, including tables and task lists. The [editor](../../dashboard/src/features/project-wiki/document-workspace.tsx) resolves relative page links. | Obsidian links, heading targets, image embeds, and [title handling](../../dashboard/rendering/report-model.ts) that leaves YAML at the start of a note. |
| Images | [Project images](../../dashboard/src/features/analysis/report-image.tsx) point to immutable versions. HTML and PDF include images. Markdown retains authenticated URLs. | Local image files, relative links, and a way to restore the correct pinned version. |
| Diagrams | [Markdown download](../../dashboard/rendering/report-diagrams.ts) expands shared diagram references to Mermaid. The [wiki reader](../../dashboard/src/features/design-room/design-report.tsx) renders shared references. | Render ordinary Mermaid fences on import and preserve the connection to a shared drawing where possible. |
| Charts, maps, and data tables | [Report results](../../dashboard/rendering/report-generation.ts) load from the originating worker. A Markdown reference alone cannot display them offline. | Portable snapshots, clear warnings for missing results, and a way to keep live references on return. |
| Concurrent edits | [Page publishing](../../dashboard/src/features/project-wiki/wiki-page.tsx) checks the base version and keeps a stale draft. **Continue from this version** changes the base without combining the texts. [Drawings](../../dashboard/src/features/design-room/drawing-board.tsx) already use `node-diff3`. | A shared comparison and merge workflow for browser drafts and imported notes. |

The audit passed 13 unit tests for the wiki tree, report model, and diagram export, all 18 [wiki browser tests](../../dashboard/tests/project-wiki.spec.ts), and three [project file API tests](../../internal/api/project_files_test.go). These tests cover today's behavior. The proposed Obsidian round trip still needs a real vault test.

## What the user does

| Action | Result |
| --- | --- |
| **Export → Page with attachments** | Download a ZIP with one Markdown note and the files it displays. List links to other pages left outside the package. Keep **Download Markdown** for a plain file. |
| **Pages → Export vault** | Unzip the archive and [open the folder in Obsidian](https://help.obsidian.md/data-storage). Include every published wiki page, the published design plan, standalone diagrams, and referenced assets. |
| **Import page** | Choose a Markdown file or a page ZIP. Preview the destination, rendered page, missing assets, and changes before publishing. |
| **Import vault** | Choose a ZIP from Obsidian or Harbormaster. Review new, changed, unchanged, conflicting, and unsupported files. Publish only the selected changes. |

Allow import into an empty wiki. Show each page with its required assets so a user can select a subset without breaking embeds. Show the same comparison when a teammate publishes during a browser edit. Keep review private until confirmation. No file absent from an import triggers a deletion. Treat an unrecognized rename as a proposed new file and leave the old page intact.

## How rich content survives

- **Paths and links.** Start with stored paths relative to `docs/`. Give generated notes and converted `.markdown` names unique `.md` paths. Preserve sidebar placement separately. Rewrite links using the complete path map, including links to the plan and diagrams. Resolve [wikilinks](https://help.obsidian.md/links) such as `[[Ops/Recovery#Restore|runbook]]`. Ask the user to disambiguate duplicate names. Leave code examples untouched.
- **Text.** Preserve [YAML properties](https://help.obsidian.md/properties), aliases, tags, tables, task lists, and fenced code. Keep an absent H1 absent. Render callouts as readable quotations at minimum. Report unsupported note transclusions, plugin blocks, and attachment types while preserving their source.
- **Images.** Copy the exact PNG, JPEG, GIF, or WebP bytes used by the page. Distinguish two versions with the same filename. Preserve alt text. Accept relative Markdown images and [Obsidian image embeds](https://help.obsidian.md/embeds). Reuse identical assets, upload changed assets as new versions, and pin the resulting references before publishing the page.
- **Designs.** Export the plan as Markdown and each drawing as a note with editable Mermaid. Include inline Mermaid for a standalone page. Restore unchanged shared references on return. Show edits to shared drawings separately and require explicit approval before changing every page that uses one. A foreign drawing can stay as inline Mermaid.
- **Results.** Export charts and maps as local images with captions, legends, and attribution. Export the displayed table rows as Markdown and retain truncation notices. Show unavailable results before download. Restore unchanged live references only when the destination can resolve them. Offer edited snapshots as static content.

Read published file versions once for each export. If the page list or design revisions change during collection, flag the affected items and offer a retry.

Use a versioned `.harbormaster/manifest.json` inside the ZIP to map portable paths to project paths, versions, layout details, and transformed blocks. Record hashes of the exported bytes. Keep the original Markdown retrievable by version for comparison. Avoid storing historical page contents in the archive. Ordinary vaults must work without a manifest.

For a foreign vault, derive folders from note paths. For a returning vault, merge layout changes separately so stale order and icon data cannot overwrite newer choices.

Treat the manifest as untrusted input. Verify each claimed base against the authorized project, path, and version. Validate transformations against that base before restoring references. If the base cannot be verified, require manual comparison. Exclude private drafts, unrelated project files, credentials, `.obsidian/`, trash, and plugin settings. Reject unsafe paths, symlinks, and duplicate normalized destinations. Bound entry count and decompressed size before processing content. Enforce the existing [file and project limits](../content/docs/architecture/contracts.md#project-files).

## How two people edit safely

Suppose Alice exports Recovery at version 7. Bob changes the first paragraph in the dashboard and publishes version 8. Alice changes the checklist in Obsidian. On import, show a proposed version that contains both changes. If both edited the same line, show both texts and keep the decision with Alice.

Compare the last common text, the current shared text, and the incoming text. Restore portable links and unchanged embeds before comparing. A browser draft uses the version where editing began. A returning ZIP uses its verified export version.

| Comparison | Proposed action |
| --- | --- |
| A new path has no shared counterpart | Create only if the destination is still free. |
| Both texts match, or only the shared page changed | Skip the write. Keep the current shared page. |
| Only the incoming text changed | Show the diff and offer an update. |
| Both changed in separate places | Preview a three-way merge and require confirmation. |
| Edits overlap, a shared page was deleted, or a binary changed on both sides | Pause that item. Offer to keep the shared copy, save a separate copy, or resolve the change explicitly. |
| A plain file or foreign vault matches an existing path without a verified base | Show a two-way diff. Default to skipping the existing page. |

Submit the exact version reviewed with each [conditional file write](../../internal/api/project_files.go). Check the [plan revision](../../dashboard/src/features/design-room/design-plan.tsx), diagram room revision, and layout version separately. If a teammate publishes during review, refresh the affected comparison and preserve the user's resolution. Identify quota failures separately from stale versions. Report partial success and retry only pending items with the original idempotency keys for identical requests.

## Delivery and acceptance

1. **Build comparison first.** Reuse the same review dialog for stale browser drafts and incoming files. Test two editors, overlapping lines, independent edits, and a third save during review.
2. **Prove one rich page.** Export a page with properties, links, a table, two versions of an image, a diagram, and a worker chart. Open it offline in Obsidian. Import it unchanged and verify zero writes. Change one sentence and verify that only the page gains a version.
3. **Extend to the vault.** Test nested folders, duplicate names, a sidebar move, a design plan, standalone diagrams, and a vault without a manifest. Import into an empty project and back into the original. Verify links and layout after each transfer.
4. **Test failure and recovery.** Exercise corrupt archives, missing assets, revoked access, exhausted quotas, and interrupted uploads. Verify that the preview makes no writes and a retry creates no duplicates. Check keyboard access and phone layouts in the wiki browser suite.
