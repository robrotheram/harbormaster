# Review agent changes by testing the feature

**Proposal for Harbormaster maintainers**

Keep formal code approval and merging in GitHub or GitLab for connected teams. Give reviewers a place in Harbormaster to try the combined application, investigate risks, and send a reproducible failure back to the author. Keep local approval and integration available for projects that manage their own Git checkouts.

One feature can span several repositories. A reviewer should be able to answer a question that no single pull request settles. Can two riders reserve the last bike?

**First release.** Build on [feature-led delivery](feature-led-delivery.md). Open feature review with a short list of risks, read-only pull request and merge request links, the CI results for each target and a verified test environment when one exists. Leave branch publication, reviewer assignment and merging with the team’s existing tools during the pilot.

## Try the City Bikes prototype

With the dashboard dependencies installed, build the [interactive prototype](../../dashboard/prototypes/review/) from the repository root.

```sh
node dashboard/prototypes/review/build.mjs
```

Open `dashboard/artifacts/review-prototype.html` in a browser. The demo runs offline. The bike station runs in memory, and the suggestions, diffs, CI and provider events use sample data. It cannot start an agent, publish a comment or merge code.

In **Reserve the last bike**, both repositories pass continuous integration (CI). Run the two requests together. Both riders receive a reservation. Follow the agent's suggestion to inspect `src/reserve.ts`. Both requests can read the same bike count before either updates it.

Select **Request changes**, edit the feedback, then choose **Record blocker** and **Load proposed fix**. Only two files changed since the failed test. The API now checks and updates the count in one statement. The new test in `test/reserve.test.ts` checks that the service stores exactly one reservation.

Repeat the race with one bike. Expect one confirmation and one sold-out response. Choose **Confirm result**. The objection is still open. Use **Resolve blocker** to record why the evidence is sufficient, or keep the objection open. Then return to the linked requests for formal review.

Three other paths are worth trying.

- In **Try app**, reserve as each rider separately. Reset the station and send both requests at once. Compare the service responses. These experiments leave the recorded review decision alone.
- In **CI & targets**, change the API target to `release/2.5`. The previous test stays in **History**. Repeat the human test for the new target. Use **Simulate CI or a branch update** to fail a job. **Continue in GitLab** remains available. Simulate GitLab reporting a merge and check that the web change stays open.
- Switch to **Demo · Local only** to try local approval and integration. Set a job to **Unavailable**. After confirming the two-rider result and resolving the blocker, you can approve locally and integrate both branches. Changing demo projects or reloading resets all progress.

Run `node dashboard/prototypes/review/check.mjs` after building to exercise both workflows with Playwright and Chromium.

## What Harbormaster does today

The [task review](../content/docs/reviews.md) records approval against an attempt and an exact set of Git changes. The controller can then merge into local Main. The [feature workflow](../content/docs/issue-board.md#try-the-combined-result) combines multiple tasks in temporary Git storage. It records test instructions, an optional environment or CI link, and human observations. Teams supply the test environment.

The author's live preview can change during review. The existing [agent review](../../dashboard/src/features/delivery/agent-review.tsx) also works against live files. Neither establishes what ran in a particular build. The rest of this proposal describes new behavior.

## Let the project choose who can merge

An administrator selects the review policy for the project. Reviewers see the policy beside the target branches. They cannot switch a blocked corporate review to local integration.

| Project policy | Decision in Harbormaster | Who merges |
| --- | --- | --- |
| GitHub or GitLab | Record test results and share selected evidence on the linked request. | An authorized person or queue on the provider, under the repository's rules. |
| Local | The eligible reviewer approves the exact revision after resolving blockers and completing any required human review. | The task controller integrates into the selected local branches. Publication remains separate. |

For connected projects, link an existing request first. Always offer a direct link, even if CI has failed. Reuse the provider's discussion, reviewer assignments and merge controls. Confirming behavior in Harbormaster records a test result. Teams can keep that step optional. A reviewer who approves in GitHub or GitLab never needs to submit the same approval here.

Start with read access. The existing [repository connections](../content/docs/repository-connections.md) support issue import. Require separate permission for posting evidence and publishing branches. Later, let the controller inspect outgoing changes, publish a task branch and open a draft request. If access expires, mark the review status unknown and keep the original request link available.

### Select each target before work starts

| Repository | Review | Target branch |
| --- | --- | --- |
| `availability-api` | GitLab merge request !82 | `release/2.4` |
| `rider-web` | GitHub pull request #317 | `develop` |

Start each task from the selected target for that repository. Show the source and target branch names and commit IDs before review. For local projects, prepare changes in isolated checkouts. Leave the shared Main checkout on its current branch. If the same fix must also land on another release branch, open a separate backport with its own comparison, checks and approval.

A candidate identifies the combination under test. Record the task attempts, source snapshots including uncommitted edits, target branches and commits, and combined Git trees. When a CI job ran on a different commit, identify that commit beside its result.

If a person changes the target branch, show the new comparison and require a fresh candidate even when both branches point to the same commit. If a target advances, identify which service moved. Keep past decisions in history and request a retest. Recheck the targets before local integration. Stop on a conflict or unexpected change.

Track each merge separately. If the API lands first, verify its tree matches the tested version. If it differs or the web change conflicts, show the API commit and the unresolved web request. Rebuild the candidate against the landed API before retrying the web change. Keep the feature open until every required repository lands. Track deployment separately.

## Give the reviewer a short list with evidence

Open the review on the acceptance example, unresolved objections, and the largest remaining uncertainty. Ask an agent to inspect the frozen changes and group findings by behavior. For each finding, show what could fail, which test would expose it, and a link to the exact changed lines or trace.

For City Bikes, lead with the simultaneous requests. Separate the agent's prediction of a race from the recorded responses and the tester's judgment. List files the agent skipped, truncated patches, untested services, and edits outside the agreed scope. Preserve access to every file and the full diff even if the agent fails.

On a retest, open the previous failure beside the changes since that review. Retain viewed marks for unchanged files using the existing file fingerprints. An agent can draft a correction request. The controller decides whether to edit the code or send the request.

The [December workflow experiments](feature-workflow-experiments.md) found that an unrelated edit and retest could leave an objection open through integration. Preserve the [blocker rules now in task review](../content/docs/reviews.md#review-changes-together) when adding new targets. Each objection stays open across revisions until an authorized person explicitly resolves it. Record who resolved it and why. Check for unresolved blockers again immediately before any local merge.

## Show what CI actually tested

Read CI status from the linked requests. Leave branch protections, required checks and merge permissions in GitHub or GitLab. Harbormaster does not fetch those settings or decide whether a remote merge is allowed. CI status never blocks a commit, push, local approval or local integration in Harbormaster. The remote can still reject a push or merge under its own rules.

For each job, show its provider, result, tested commit and link to the run. Keep skipped, pending, unavailable and outdated results visible. When a job fails, link to the failing step if available. For City Bikes, a passing API build can still miss the race. A reviewer can request a concurrency test and record a human blocker until the team demonstrates a fix.

[GitHub can evaluate checks on a test merge commit](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/troubleshooting-required-status-checks). [GitLab merge request pipelines](https://docs.gitlab.com/ci/pipelines/merge_request_pipelines/) test the source branch alone. [Merged results pipelines](https://docs.gitlab.com/ci/pipelines/merged_results_pipelines/) test a temporary merge commit. Match the provider's actual tested commit to the candidate before displaying coverage.

## Let a teammate run the example

Reuse an existing CI environment such as a [GitLab review app](https://docs.gitlab.com/ci/review_apps/) first. Require a build record that identifies every deployed service and image digest. Verify that record against the candidate. A URL alone leaves the environment unverified.

Offer the full application and a direct service test. Give the tester a resettable fixture, expected results, and access to sanitized requests and logs. Mark simulated dependencies. If a service expires or the versions drift, stop the test and explain what needs rebuilding.

Use synthetic data and time-limited access. Keep provider credentials, private chats, and the author's worker outside the environment. Check project and repository permissions before showing evidence. Let the reviewer preview exactly what leaves Harbormaster.

## Pilot the change

1. Start with read-only provider links, the evidence summary, and comparison with the last review. Measure time to find the seeded race against today's diff view.
2. Connect CI builds and replay the example. A reviewer without worker access must reproduce the failure, reject a stale build, and verify the fix.
3. Add controlled publication. Verify that failed and unavailable CI results leave local approval and publication available. Test a moved target, a branch change at the same commit, a partial merge, and revoked access. Require zero false reports of a completed merge.

Compare median active review time and missed defects across both workflows. Include time spent retesting. Expand the pilot only if reviewers spend less time and catch at least as many seeded defects.
