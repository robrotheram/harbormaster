# Which files need a human review?

**Design proposal for Harbormaster.** Start with software tasks that use project worktrees. Extend [Suggested and Review next](../content/docs/reviews.md#choose-where-to-start). Harbormaster chooses where to direct attention and explains why. Trivy supplies security findings. People decide what to inspect, what to challenge, and whether to approve.

## Try the offline demo

With the dashboard dependencies installed, build the [City Bikes demo](../../dashboard/prototypes/review-priority/) from the repository root.

```sh
node dashboard/prototypes/review-priority/build.mjs
```

Open `dashboard/artifacts/review-priority.html` in a browser. The file contains two sample revisions. It simulates scans, agent drafts, tasks, comments, and decisions. It never reads a checkout, contacts a provider, or runs an agent.

1. In **Suggested**, hide the ratings. The reasons and order stay the same. Mark the lockfile **Viewed**, then open `src/reserve.ts` and its related test.
2. In **Security**, filter to **New**. Select both packages and choose **Request changes**. Edit the combined draft and send the sample request.
3. Choose **Load proposed fix**. **Since review** shows the lockfile and the updated test. Open **Security** and filter to **Fixed** to find both packages.
4. Use **Reset demo** to try a different decision. **Finish review** allows approval with the Critical warning. To try a human blocker, expand a finding, select **Discuss**, and post a comment with **Block integration**. Resolve it in **Activity**.

When browser storage is available, the demo remembers the revision, rating preference, and viewed marks. Reloading clears the rest of the session. **Reset demo** clears both. Run `node dashboard/prototypes/review-priority/check.mjs` after building to exercise the offline workflows in Chromium.

## First release and dependency budget

Use the Git installation in the [worker image](../../workspace/Dockerfile), the existing dashboard components, and the Go control plane. **Trivy is the only new worker tool.** Its vulnerability databases and checks need a trusted update source. The [image scan in Harbormaster's own CI](../../.github/workflows/check.yml) does not install Trivy in project workers.

Plan for no new Go modules, dashboard packages, services, or model subscriptions. Run no model calls during ranking or scanning. A reviewer can still request help from an existing agent.

| Include | Reuse | Main implementation cost |
| --- | --- | --- |
| Change size, related files, and test hints | Git and the current review file list | One bounded statistics pass per repository and filename matching |
| Project priorities | Project metadata and administrator settings | A small list of watched paths and validation |
| Resume a review on this device | Existing file fingerprints and browser storage | One saved comparison per task, scoped to the reviewer |
| Security tables and rescans | Existing worker and review snapshot | The largest addition. Package Trivy, maintain its data, isolate scans, and compare results |
| Finding history and bulk actions | Discussion, change requests, planned tasks, and the controller's draft | Link evidence and prefill editable forms |

Deliver the file suggestions independently of the scanner. If a proposed signal needs another parser, a background service, or a full repository index, leave that signal out.

## Where to start in an eight-file change

Two riders reserved the last bike in the [City Bikes example](agent-assisted-review.md). The tester recorded the failure and named `src/reserve.ts`. The author changed eight files. The reviewer opens **Review** and sees three starting points.

| Suggested file | Review priority | Reason shown |
| --- | --- | --- |
| `package-lock.json` | 5/5 | New Critical vulnerability |
| `src/reserve.ts` | 4/5 | Named in the failed test |
| `db/schema.sql` | 3/5 | Database schema changed |

Selecting a file opens its diff directly. Omit the review description and suggested questions. Reviewers can open the original test feedback or inspect the file's [security findings](#security-findings) on demand.

The other five files stay in **All files**, in their original order. The reviewer can jump to the new test, run the two requests, and record the result. A passing test leaves any human blocker open until an authorized person resolves it.

## What the rating means

**Review priority** answers “Where would my attention help most on this revision?” A higher number means look sooner. The rating says nothing about the author, long-term file health, or the probability that the change works.

Start with five levels. Use the strongest applicable signal once. Ten reports about one package do not add ten points. These are proposed defaults for a pilot.

| Priority | Strongest evidence | Example reason |
| --- | --- | --- |
| 5 | A new suspected secret or Critical finding from Trivy, or a project minimum of 5 | Possible secret added on line 18 |
| 4 | A new High finding, a file named in the last failed feature test, a change in a repository marked **Unchanged**, or a project minimum of 4 | Named in the failed test |
| 3 | An access, contract, migration, schema, or deployment path, a deleted source or test file, a large source change without a matching test change, or a project minimum of 3 | 124 lines changed, no matching test changed |
| 2 | Other source or test changes | Application code changed |
| 1 | Routine documentation, generated files, assets, or lockfile changes without stronger evidence | Dependency file changed |

Apply direct evidence before file type. A lockfile can reach 5. A path match can suggest a question but cannot establish a vulnerability. Use only exact, unambiguous references in shared feedback for the same feature brief. Exclude private chats, agent replies, and personal viewing history from the rating. Show **Unrated** if file identity or change data is missing. Show scan coverage independently.

### Link related changes and tests

Pair implementation and test files from the same repository when the match is unambiguous. Start with common conventions such as `reserve.go` and `reserve_test.go`, or `src/reserve.ts` and `test/reserve.test.ts`. Require a unique match by relative path or name. Use explicit paths from the same feature's shared contract or failed test to link related changes. A shared directory alone proves no relationship.

Offer **Related changes** in the file header when links exist. Opening a test or contract keeps a way back to the original diff. Related files stay in **All files**. A link alone takes no extra place in **Suggested**. A related file with its own strong evidence still qualifies.

Use one optional Git `--numstat` comparison of the same merge base and proposed tree as the diff. Count added and deleted lines together. Try 100 changed lines as the pilot threshold for a large source change. Exclude generated files, lockfiles, binaries, and tests from this size rule. Treat unavailable statistics as unknown. Never fetch every patch or delay approval to fill a gap.

For example, an ordinary 124-line edit to `src/reserve.ts` earns 3/5 when the complete change list has no matching test edit. If a matching test changed, the size rule alone contributes nothing. A previous failed test naming that file still earns 4/5. With incomplete lists or ambiguous matches, omit the test hint. A deleted test warrants its own review and supplies no evidence of testing.

The [existing CI data](../../internal/forge/review.go) identifies jobs, commits, results, and links. Show matching checks and distinguish an older commit. Never translate a passing job or a filename match into measured coverage. Leave coverage unknown without a report for the reviewed revision.

### Let projects identify sensitive paths

In **Project settings**, reuse the [administrator settings](../../dashboard/src/features/projects/settings.tsx) and [project metadata](../../internal/api/feature_reviews.go) to store a repository, an exact file or directory, and a minimum priority of 3, 4, or 5. Start with an empty list. For example, a team can give `api/payments/` a minimum of 4. Show **Project priority for payments/** when that determines the rating.

Validate repository and relative path on the server. Match directory boundaries, so `payments/` never matches `payments-old/`. Use the highest applicable minimum. Rules can only raise priority. Only scanner evidence can trigger a security warning. Editing a path rule never changes approval policy or requires a rescan.

### Keep the list short

1. Keep merge conflicts and open human blockers first. Show every unresolved blocker in **Discussion**, including earlier revisions and concerns without a current file. Link earlier comments to their original evidence.
2. Put new suspected secrets and Critical findings next, ahead of other priority 5 files. Then show files with other open discussions. Sort remaining files by descending priority. Break ties with explicit tester feedback first, then original diff order. Show one row per file and make every reason available from it.
3. Suggest up to five files, normally only priority 3 or higher and files with open concerns. With no such files, offer one unviewed source change as a starting point. For routine changes alone, open **All files**. Do not fill empty places.
4. Keep counts and links to **all** conflicts, blockers, and security findings outside the five-file limit. Include findings on viewed files and findings without a matching changed path. A sixth urgent item must still be visible.

**Review next** uses the same list and skips viewed files for routine navigation. **Viewed** never clears an issue. Freeze the list while someone reads it. If new evidence arrives, update the reason in place or offer a link to the affected file. Preserve the selected lines, scroll position, and draft. Rebuild on a new revision or when the reviewer reopens **Suggested**.

### Return to a correction

Extend [personal review progress](../../dashboard/src/features/work/thread-review.tsx) across visits on the same browser for signed-in reviewers. Store one bounded record per reviewer, project, and task. Keep only the revision identifier, opaque file fingerprints, and viewed marks. Keep paths, source, discussion, and findings out of browser storage. Fall back to tab memory for anonymous sessions or unavailable storage.

On return, compare complete lists to offer **Changed since your last review**. Show current files with new fingerprints. This covers added and modified files, including files marked deleted in Git. Fingerprints alone cannot name a path that left the diff. Use the [existing feature comparison](../../internal/api/feature_evidence.go) for removed paths when available. Omit the comparison if either list is incomplete.

Hold the comparison steady for this visit. Save the latest complete list when the person marks a file or submits a review. Opening a task alone never replaces the last review. Limit saved tasks by evicting the least recently used records. Missing records simply start a fresh review.

If the author changed only the test in City Bikes, link straight to that test. Keep **Viewed** on identical fingerprints. A newly reported concern on an unchanged file still appears beside the comparison. Keep earlier failures and open blockers within reach. The comparison helps the person resume and never changes the scope of approval.

## Let people choose how to review

Show the rating and a short reason beside each suggestion by default. Start with **Show priority ratings** checked in **Task settings** beside the diff preferences. Remember the choice for the signed-in user on this device. If storage is unavailable, keep it in memory. Clearing the checkbox hides only the numbers in **Suggested**, **All files**, and **Review next**. Harbormaster still uses the ratings to rank files. Reasons, order, security warnings, and decisions stay the same.

Keep the existing file list beside the diff. Link to the exact hunk when the evidence identifies one. For a file-level hint, open the file without inventing a line. On phones, keep the reason in **Files**. Place **Test feedback** beside the relevant change when available. Use the dashboard's checkbox, buttons, and disclosure controls. Give each action a keyboard focus indicator and an accessible name. Never rely on color or hover to convey severity.

**Finish review** states the scope, for example, “You viewed 3 of 8 files. Approval covers all 8.” Include remaining blockers, significant findings, and gaps in coverage. Reviewers can request changes at any time. No one has to mark files viewed. No rating can approve, assign a reviewer, satisfy a feature test, resolve a discussion, or merge.

## Security findings

### Across the review

Add **Security** beside **Suggested** and **All files**. Show the current finding count on the tab. Selecting it gives the table the full width of the review. Include every repository scanned for this revision, including unchanged files, generated files, and findings without a file location. Preserve the reviewer's place in the diff.

In this illustrative City Bikes scan, **Security 6** includes two new findings, three existing findings, and one with an unknown comparison. One fixed finding is available separately. The package names, versions, and identifiers below are examples.

| Severity | Finding | Location | Change | Fix |
| --- | --- | --- | --- | --- |
| Critical | `example-parser` 2.4.0 | `api/package-lock.json` | New | Upgrade to 2.4.1 |
| High | `route-kit` 1.8.2 | `api/package-lock.json` | New | Upgrade to 1.8.5 |
| High | Suspected API token | `api/config/staging.env`, line 14 | Existing | Check credential |
| Medium | Missing memory limit | `ops/deploy/api.yaml`, line 27 | Existing | Set a limit |
| Medium | `station-client` 3.0.1 | `web`, no file location | Unknown | No fix listed |
| Low | `bike-utils` 1.2.0 | `api/package-lock.json` | Existing | Upgrade to 1.2.3 |

Each row represents one distinct occurrence. Collapse duplicate reports of the same occurrence. Keep separate occurrences in different locations or repositories. Count **New**, **Existing**, and **Unknown** as current. Offer **Fixed** as a separate filter. Never infer a fix from a failed or incomplete scan.

Sort by severity, then put new findings first within each severity. Use repository, path, and finding ID for stable ties. Let reviewers sort by severity or change, search by package, file, repository, or advisory ID, and filter by severity, type, and change. Show the matching count and **Clear filters**. Paginate large sets after filtering and sorting. The tab count and urgent warning always cover the whole revision.

Open a finding to see the scanner rule or advisory ID, affected resource, and remediation when available. For suspected secrets, show only the rule and location as evidence. Never render or index matched values. Link a changed file to its diff and highlight the relevant line when known. Label unchanged files and missing locations explicitly. Never link them to an unrelated change.

### In one file

Under the diff, **Security findings (3)** opens a compact table for `api/package-lock.json`. Reuse the same records, severity labels, and ordering. Omit the repeated path. Include a line link when Trivy identifies a line. Opening the file from **Security** expands the table and focuses the selected finding. Opening it from **Suggested** leaves the table collapsed.

| Severity | Finding | Change | Fix |
| --- | --- | --- | --- |
| Critical | `example-parser` 2.4.0 | New | Upgrade to 2.4.1 |
| High | `route-kit` 1.8.2 | New | Upgrade to 1.8.5 |
| Low | `bike-utils` 1.2.0 | Existing | Upgrade to 1.2.3 |

Show all current findings for that repository and path, even when the reviewer filtered the overall table. **Back to Security** restores the previous filters, sort, page, and focused row. Switching files, marking a file **Viewed**, or hiding ratings never changes security counts.

Use the [shared table](../../dashboard/src/components/ui/table.tsx) with labelled column headers and keyboard controls. On narrow screens, stack the location under the finding and the change under severity. Keep the fix available in the row details. Use text for every severity and status.

Show scan coverage next to the table. Distinguish **No findings in scanned files**, **No matches for these filters**, and **Scan incomplete**. List skipped repositories or checks and show partial counts as provisional. A missing baseline makes the comparison **Unknown**.

### Act on findings together

Use checkboxes in both tables. **Select page** covers visible rows only. Show the selection count and permitted draft actions after the reviewer selects a current finding. Clear selection when filters, file scope, or revision change. Keep **Rescan** available at review level even with no findings.

| Action | Result |
| --- | --- |
| **Request changes** | Put selected findings in one [editable request](../../dashboard/src/features/work/work-thread.tsx) for an eligible reviewer. Show the dashboard's 1,000-character limit. If the draft is too long, offer to edit it or move follow-up work into a task. Never silently omit findings. |
| **Create task** | Prefill one [planned task](../../dashboard/src/features/delivery/new-issue.tsx) with the affected files, suggested fixes, and a reference to the review. Saving leaves the task idle. |
| **Draft instructions** | Let the controller append the selected fixes to the [existing private draft](../../dashboard/src/features/work/correction-actions.tsx). Preserve unsent text. Only sending starts an agent run. |
| **Rescan** | Request one fresh scan of the current revision. Share it with other reviewers and show progress. |

For example, the two new lockfile findings become one request to update `example-parser` to 2.4.1 and `route-kit` to 1.8.5. The reviewer can edit it before sending. The controller can inspect the resulting diff and rescan. No action automatically changes a dependency, posts to a provider, or marks a finding fixed.

Check permissions and the current revision when preparing and submitting an action. The [change request handler](../../internal/api/work_execution.go) checks the attempt. Finding-based requests also need a version check because an edit can change the diff within that attempt. If the evidence changed, preserve the draft and ask the reviewer to recheck it before sending.

Treat scanner text as untrusted. Build suggestions from validated identifiers, paths, and fix versions. For secrets, include only the rule and location. Keep raw scan output, private conversations, and code excerpts out of these drafts.

### Remember earlier decisions

From one finding, **Discuss** can start an editable **Possible false positive** or **Accepted risk** note. Posting uses the [existing discussion](../../internal/store/review_discussion.go) with the author, time, and revision. Add an optional finding reference to the thread. Store only the reference and the person's note. Neither note suppresses a warning, grants an exception, resolves a blocker, or changes the scanner's result.

Link an earlier discussion when the same task, repository, file fingerprint, and finding identity still match. Otherwise leave it in discussion history. For a finding with no reliable file identity, keep the note on its original revision.

For a repeat review, show **Returned** in the details if the last complete comparison marked that occurrence **Fixed** and it appears again. Require the same base, compatible scanner inputs, and an unambiguous match. Retain only the last complete comparison for this task alongside the current one. If either is unavailable, omit the hint. Keep the main table's change status relative to the merge base. A returned issue counts once.

### Security warnings and local approval

Show a prominent warning above the diff and beside the decision in **Finish review** for any new suspected secret or Critical Trivy finding. Name the severity or suspected secret and show the count. Selecting the warning opens the relevant rows in **Security**, even when the previous filters excluded them. Keep the warning visible when ratings are hidden or a file is marked **Viewed**.

All scanner findings are advisory. **Approve** stays available to eligible reviewers under the [existing approval rules](../../internal/api/work_files.go). No acknowledgement, exception, or written reason is required. A reviewer can inspect the evidence, request changes, or post a comment with **Block integration**. Only a person can create a blocker. [Existing blocker rules](../content/docs/reviews.md#review-changes-together) still apply after a rescan, edit, or handoff.

Keep review, approval, and integration available while a scan runs. If a check fails, skips files, or lacks a comparable baseline, show what is unknown and offer **Retry**. Never label an unavailable check as passed. If a warning arrives after approval, show it before integration. The result alone never invalidates approval or pauses integration.

For [GitHub or GitLab review](../content/docs/issue-board.md#choose-where-to-review-and-merge), show evidence and link to the request. The provider owns approval and merge policy. Keep CI status separate from local scan results.

## How Harbormaster produces the evidence

**Build the ranking and review workflow here.** Start with one deterministic set of rules. Extend the [current shortlist](../../dashboard/src/features/work/review-focus.ts) and [review desk](../../dashboard/src/features/work/thread-review.tsx). Keep the feature's combined test and its risk classification separate. Reuse its shared evidence when the brief and task match.

**Run Trivy directly.** Use the [filesystem scanner](https://trivy.dev/docs/latest/target/filesystem/) with `vuln,misconfig,secret` and [JSON output](https://trivy.dev/docs/latest/references/configuration/cli/trivy_filesystem/). Trivy owns detection and severity. Report coverage of supported dependencies, infrastructure configuration, and secrets. This scan cannot establish application correctness, image safety, or absence of secrets in Git history.

1. On first review, authorize the request and reuse a matching result. If needed, start one bounded background scan on a capable worker. Return the diff and initial suggestions immediately. Combine concurrent requests for the same inputs. Cancel obsolete scans. A stopped worker, missing tool, or missing database leaves review usable with an explicit scan status.
2. In the worker, use the [approval comparison](../../internal/workspace/approve_thread.go) for each repository. Verify the requested version under the project lock. Capture bounded, read-only copies of the merge base and proposed tree, including uncommitted changes, before [temporary Git objects](../../internal/workspace/review_git.go) disappear. Release the lock before scanning. Never scan the live worker directory.
3. Run a pinned Trivy binary with the same trusted database, checks, and configuration on both copies. Keep updates separate. Isolate the scan from credentials, network access, repository-controlled settings, and executable hooks. Exclude private paths and links outside the snapshot. Limit time, bytes, and output. Report skipped inputs. Delete temporary copies on completion or cancellation.
4. Compare like findings by repository, target path, rule or advisory, and affected package or resource. Distinguish **New**, **Existing**, **Fixed**, and **Unknown**. Match occurrences conservatively. A moved line alone cannot establish a new finding. If comparison is ambiguous, report uncertainty. Keep existing findings discoverable without repeatedly promoting unrelated debt.
5. Return only validated, bounded fields. Keep raw reports, matched secret values, source snippets, and scanner logs out of shared records and prompts. For a suspected secret, show the rule and location. Keep **Ask an agent** opt-in. Exclude affected excerpts from agent requests, including removed lines. If a selected excerpt cannot be checked, withhold it and explain why.
6. Bind results to project, task, attempt, review version, repository, scanner version, database, checks, and configuration. Bind file links to path and fingerprint. Verify identity before publishing findings or opening a line. Discard stale results after an edit or target change. A retained bookmark conveys no scan coverage.

Keep the scoring rules in one place. The dashboard can compute the rating from shared file metadata and sanitized evidence without requesting every patch. Use a bounded control plane cache with project access checks. Reuse a scan of an unchanged base only within the same project and repository with identical scan inputs. A cache miss or restart can require a rescan. Keep approval and integration independent of the cache.

## What to leave out

These cuts keep implementation and maintenance costs down. Use the pilot to identify missed issues and measure how much work the remaining features save.

| Drop | Reason | Keep instead |
| --- | --- | --- |
| Language parsers, complexity scoring, and a caller graph | Each language needs maintenance and accurate dependency resolution. | Measured diff size, explicit contract links, and related tests |
| Running tests for review and importing coverage formats | Requires build environments, artifact access, and reliable revision matching. | Existing CI links and precise test-change hints |
| Historical churn and defect mining, persistent health grades, and a repository health dashboard | Reliable before-and-after scores need history, consistent measurements, and storage across branches and renames. | One review priority, recent review progress, and the security comparison |
| Cross-device review sync and permanent finding history | Introduces personal data retention and synchronization work. | Same-browser progress, short-lived comparisons, and durable human discussions |
| Custom rule language, automatic AI reviews, and generated patches | Requires a separate rules runtime or repeated model calls and validation. | Watched paths, scanner fixes, and human-directed agent drafts |
| Additional SAST tools, Git history secret scanning, and container image scans in the review worker | Adds scanner or rule maintenance, repository history access, or image retrieval. | Trivy filesystem scanning and links to checks that the project already runs |
| Posting to GitHub or GitLab, a public findings API, and a separate job service | Adds write permissions, integration contracts, and operational work. | Provider links, project review actions, and bounded worker scans |

## How to decide whether to ship

Compare today's **Suggested** with the proposed design on matched changes. Include the two-rider failure, a small access change, a vulnerable lockfile, a documentation-only task, and a follow-up edit. Include a seeded defect in a low-ranked file to measure misplaced trust.

Measure active review time including retests, time to find the first material issue, missed defects, and unnecessary interruptions. Ask reviewers what their approval covered. Pilot with ratings hidden and visible. Expand only if reviewers spend less time without missing more defects.

Measure the extra Git time, worker memory, temporary disk, scanner data refresh cost, and cold and repeated scan times on small and large repositories. Confirm that two reviewers share one scan. If the statistics pass slows initial review, remove the size rule. If a worker cannot isolate the scanner or stay within its resource limits, report it as unavailable there. Do not add infrastructure or weaken isolation to make the pilot pass.

Before rollout, check these cases on desktop and phone with keyboard and touch controls.

- A new reviewer sees ratings and reasons. Hiding ratings preserves the order, reasons, and warnings. Reopening the task restores that person's preference.
- A project path raises priority without creating a security warning. Ambiguous tests, partial diffs, and stale CI results never produce a coverage claim.
- Reopening the browser restores only that person's progress. A second reviewer starts independently. A missing comparison never appears as an empty diff.
- The six current City Bikes findings include the three in the lockfile. The fixed finding stays outside that count. Searching, filtering, and returning from a file preserve the correct rows and keyboard focus.
- Two selected findings produce one editable draft. Cancel, stale results, and an oversized draft send nothing. Only the controller can send instructions to the agent.
- An earlier false-positive note leaves the warning visible. A finding that returns after a verified fix appears once. Incomplete comparisons never imply a regression.
- An unchanged file and a finding with no location remain accessible. A skipped repository shows incomplete coverage. No secret value appears in a table, detail view, or search result.
- Six urgent findings remain accessible. A suspected secret and a Critical finding both show prominent warnings. An eligible reviewer can approve without an extra step.
- Missing scanner data and a late finding after approval leave local integration available. A human blocker from an earlier attempt still prevents it.
- A changed target invalidates stale evidence. Duplicate filenames in different repositories link to the correct diff. Private content stays private.
- A person can still reach every changed file. No machine action can approve the work.
