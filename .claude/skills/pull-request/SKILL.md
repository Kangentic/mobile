---
description: Create a PR and drive its CI checks to all-green (auto-fixing code along the way), then stop. Never merges. This is the Testing column skill. Use /merge-pull-request to merge a green PR.
allowed-tools: Read, Glob, Grep, Edit, Write, Bash(git:*), Bash(npm:*), Bash(npx:*), Bash(gh:*), Agent
argument-hint: [commit message]
---

# Pull Request

Commit, rebase, create a pull request, and drive its CI checks to all-green. This is the **Testing
column** skill: it offloads CI checks to GitHub Actions instead of running them on the local
machine, then auto-fixes any failures until the PR is green.

It **never merges**. A green run ends on the line `PR: ready to merge`, and the Testing column's
"On to Merge" turn-end row (`kangentic.json`) reads that line and moves the task Testing -> Merge,
where `/merge-pull-request` merges it and pulls the result back into the local `main` checkout.
See "Outcome line" below.

**Usage:** `/pull-request [commit message]`

**User-provided commit message (if any):** $ARGUMENTS

## Mobile differences from the desktop repo's flow

- **CI is live, and `main` is protected.** `.github/workflows/ci.yml` runs each check as its own
  parallel job: `Lint (ESLint)`, `Type check (tsc)`, `Unit Tests (Vitest)`,
  `Component Tests (Jest)`, `Native config (prebuild)`, and `Release counters (stores)`
  (pull requests only). `.github/workflows/e2e.yml` adds
  `E2E Tests (Maestro)`. Plus `cla`. Never treat `CLA Assistant` alone as all-green: confirm the
  registered check names with `gh pr checks <branch>` and wait for every one of them. A real check
  can take a moment to register after a push, so if only `CLA Assistant` appears, re-poll rather
  than concluding no other check is coming.
- **E2E is the long pole.** It builds a real signed APK and boots an Android emulator, so budget
  far longer for it than the other tiers and do not mistake its pending state for a hang. The
  component tier also surfaces per-shard jobs (`Component Tests (1/2)`, `(2/2)`); those are an
  implementation detail, and the single gate check per tier is what protection requires.
- **`E2E Tests (Paired)` is advisory and must stay that way.** It runs the paired flows and
  reports on every PR, but is not a required check. If it goes red, diagnose it through
  `e2e-flow-doctor`; never drive it green by weakening the job, raising a timeout, or relaxing
  `tests/unit/ciSafeMaestroFlows.test.ts`. A red advisory check does not block the merge.
- **The branch must be up to date with `main` before merging** (protection uses strict status
  checks), so a PR that has fallen behind needs a rebase even when every check is green.
- Android release builds and the iOS compile check are dispatch or tag triggered, so they never
  register on a PR. Do not wait for them.
- **Local gate.** Run `npm run typecheck` and `npm run lint` before pushing.
- **Coverage pass** runs against the live test harness.

## Pre-flight Checks

All git commands run from the **current working directory** - never `cd <path> && git ...`
(triggers an unbypassable security prompt). Use `git -C <path>` to target another directory.

1. **Detect mode:**
   - If CWD contains `.kangentic/worktrees/` - **worktree mode** (the flow below).
   - Otherwise - **main repo mode** (fall back to `/merge-back` behavior).
2. Get the current branch: `git rev-parse --abbrev-ref HEAD`. If `HEAD` (detached), warn and
   stop.
3. **Worktree mode only:** derive the project root by walking up from the worktree path (strip
   `.kangentic/worktrees/<slug>` from the worktree path).
4. Determine the source branch:
   - **Worktree mode:** `git config kangentic.baseBranch` (fallback: `main`).
   - **Main repo mode:** the current branch.
5. Run `git status --porcelain` to check for uncommitted changes.
6. Verify GitHub CLI auth: `gh auth status`. If it fails, report and stop.

**Main repo mode:** fall back to `/merge-back` behavior and stop. The PR workflow below applies
to worktree mode only.

**Except under `/release`.** A release cut from the main checkout (a session on `main` there,
not a board worktree) still needs this PR: `main` is protected, `/release` forbids `/merge-back`,
and `Release counters (stores)` runs on pull requests only. Run the workflow below from the main
checkout, with these differences (first used on v1.6.1, PR #170):

- The project root is the current directory, and the source branch is `main`.
- The bump is committed on local `main` (Step 1). It stays there, unpushed to `main`, until
  `/merge-pull-request` realigns `main` after the merge, so start no board task from the main
  checkout in that window.
- Step 1.5 takes `<desc>` from the arguments `/release` passes. There is no task, so skip
  `kangentic_get_current_task` there and Step 5b's link.
- Step 4's `git push origin HEAD:<branch>` leaves local `main` where it is.
- Step 0's typecheck can fail on route types in files nobody touched: the main checkout's
  gitignored `.expo/types/router.d.ts` goes stale. With `main`'s CI green and the route file
  present under `app/`, run `CI=1 npx expo start --port <a spare port>` in the background, stop
  that Metro once the file names the route, and run the typecheck again.
- Print no outcome line: nothing on the board reads this turn.

## Step 0 - Local gate

The point of this skill is to offload checks to CI. Keep the local gate fast:

1. If `node_modules` is missing (a fresh worktree does not share it with the main repo), run
   `npm install` first.
2. Run `npm run typecheck`; stop on failure.
3. Run `npm run lint`; stop on error (warnings do not block).

## Step 1 - Commit changes

If there are uncommitted changes (non-empty `git status --porcelain`):

1. Show `git status` and `git diff --stat`.
2. Determine the commit message (see `/commit`'s Step 2 logic - conventional commit format,
   type inferred from the diff if not supplied).
3. **Targeted doc-anchor check.** Identify changed source files (exclude `docs/`, `.claude/`).
   Read the canonical anchor list from `.claude/skills/sync-docs/SKILL.md`. If any changed file
   matches an anchor, spawn a `doc-auditor` agent with the matching files and fix any reported
   gaps with `Edit` before staging.
4. Stage: `git add -A`.
5. Write the message via the **Write tool** to `.kangentic/COMMIT_MSG.tmp`, then
   `git commit -F .kangentic/COMMIT_MSG.tmp`.

If the working tree is clean, there is nothing to stage - but **do not skip item 3.** A clean tree
usually means the Code Review pass already committed its own work (see below), and that commit can
touch doc anchors nothing has audited yet. So run item 3 against the **branch diff** instead of the
uncommitted set: run Step 2's `git fetch origin <sourceBranch>` first so the ref is current, then
`git diff --name-only origin/<sourceBranch>...HEAD`. Commit any doc fixes it produces with a
`docs:` message (the "doc fix-up" Step 1.5 skips), and then go to Step 1.5.

**Expect a commit you did not author.** A task reaching this column has usually just left **Code
Review**, which runs `/code-review` as a separate agent in the SAME worktree (`isolated` isolates
the conversation, not the filesystem). That pass fixes what it verifies, adds tests, and commits
its own work, so a `fix(review):` / `refactor(review):` / `test(review):` commit on the branch is
expected, not a mistake. So is an EMPTY `chore(review): record refuted findings and decisions`
commit: its body is the review ledger the next review pass reads back, and it lands empty when
every fix went into a file that was already dirty. A rebase merge does not carry that empty commit
to `main`, and that is expected. Leave them alone: do not squash, reword, or fold them into your
own message - their separate authorship is the point.

**And if the tree is dirty with changes you did not write**, that means one of exactly three
things, because a finished review pass normally leaves the tree clean:

- The review pass is **still running**. Its commit has not landed yet.
- A review fix touched a file that was already dirty, so it was deliberately left uncommitted and
  mixed with someone else's work. The review's own footer lists those paths by name.
- **No review pass ran** (the card skipped Code Review, or the pass was `review-only`), so the
  dirty files are the task agent's own unfinished work, which no review commit accounts for.

**Stage it and keep going, whichever case it is. Do NOT ask the user whether to include it** - the
answer is always yes, so the question only costs a round trip. Moving between active columns
performs no git writes (the app suspends or respawns a PTY and reuses the worktree untouched), so
everything in this worktree belongs to this task, and its uncommitted work belongs in this PR by
definition. It also blocks Step 3 until committed: `git rebase` refuses to start against unstaged
changes. Report the dirty paths and which case they look like, sanity-check that the diff is
coherent follow-up on the same task (Step 0's typecheck already ran on this tree; every reference
to a renamed symbol is updated), and commit. Escalate to the user only when the diff is unrelated
to the task or genuinely half-written.

## Step 1.5 - Compute the clean public branch name (never rename the local branch)

The local branch, the worktree folder, and the task's stored branch name together encode this
Kangentic board's session identity, the same way they do in the desktop repo. Never rename the
local branch.

1. `<type>` = the conventional prefix of the Step 1 commit message. If Step 1 created NO commit,
   or created only the clean-tree doc fix-up (a `docs:` commit that describes the audit, not the
   change; a clean tree is the common case now that the Code Review pass commits its own work),
   take the prefix of the most recent commit that is neither a `*(review)` commit nor that doc
   fix-up, and if there is none, default to `chore`.
2. `<desc>` = a kebab slug of the work: resolve the task with `kangentic_get_current_task`
   (pass the worktree cwd + the local branch) and slugify its title (lowercase, hyphen-joined,
   drop filler words, cap to ~4-5 meaningful words, `[a-z0-9-]` only, no
   leading/trailing/consecutive hyphens). If `$ARGUMENTS` supplied a name, prefer it.
3. `<branch>` = `<type>/<desc>`.
4. **Resuming:** if the task already has a PR (`task.pr_number` set), reuse that existing remote
   name as `<branch>`, but only when `gh pr view <pr_number> --json state,headRefName` reads
   `OPEN`. A `MERGED` or `CLOSED` one means this is a **second PR on the task** (a release task's
   follow-up, for one): its branch is usually deleted, and pushing to it would bury the new work
   under a finished PR. Compute a fresh `<branch>` with 1 to 3, and if it equals that PR's
   `headRefName`, add a suffix. Step 5b then has to move the task's stored number.

## Step 2 - Fetch latest source branch

`git fetch origin <sourceBranch>`.

## Step 3 - Rebase onto source branch

`git rebase origin/<sourceBranch>`. On conflicts: show the conflicting files
(`git diff --name-only --diff-filter=U`), resolve with `Edit`, `git add <file>`,
`git rebase --continue`, or `git rebase --abort` on user request.

## Step 3.5 - Coverage pass (gated)

If the diff (`git diff origin/<sourceBranch>...HEAD`) touches source files, spawn one
`test-builder` agent in write mode scoped to the diff: "Audit coverage of this diff and
implement any genuinely missing tests, following the tier rules and anti-flake patterns. A
clean no-op is fine if coverage is already adequate."

**Re-run any tests the Code Review pass added.** Those files went green when `/code-review` wrote
them, but against the tree as it stood then, and Step 3 has since rebased onto a source branch
that may have moved. If Step 3 reported the branch already up to date, nothing moved under them:
skip this re-run. Otherwise find them in the review commits (the pass committed itself, so they
are not sitting in the tree untracked), in one Bash call:

`git log --grep="^[a-z]*(review)[:!]" --name-only --format= origin/<sourceBranch>..HEAD`

It prints the files of every review commit; take the `tests/` paths and drop duplicates. Keep the
quotes (unquoted parentheses are a shell syntax error), and keep the pattern anchored to a
`<type>(review):` subject: a bare `--grep="(review)"` also matches any commit whose body merely
mentions `(review)`, such as a commit that edits these instructions. `/code-review`'s Step 4
ledger read keeps the bare form on purpose (it is desktop's, and it then keeps only the
`Refuted:` and `Decisions:` lines), but here every file of every matched commit would count.

Then re-run each, scoped to the file itself: `npx vitest run tests/unit/<file>.test.ts` or
`npx jest tests/components/<file>.test.tsx`. A Maestro flow the pass wrote lives under
`.maestro/`, not `tests/`, so this step never runs it: CI's E2E jobs do, on the PR, and CLAUDE.md
keeps the suite out of local pre-PR runs. An empty `chore(review):` ledger commit lists no files,
so it adds nothing here either. **Keep it scoped**: a scoped run of an added test file is allowed,
but `npm run test:unit` or a bare `npx vitest run` is a full-tier run this skill must not do. Fix
a failure here rather than spending a CI round on it.

## Step 4 - Push

`git push origin HEAD:<branch> --force-with-lease`. Never bare `--force`.

## Step 5 - Create the PR

1. PR title = the first line of the most recent commit. **Skip any `*(review)` commit** when
   choosing it: it describes the audit pass, not the change the PR is for, and it is routinely the
   newest commit on the branch.
2. PR body: write to `.kangentic/PR_BODY.tmp` with the Write tool, mirroring
   `.github/pull_request_template.md` (`## What` / `## Why` / `## How` / `## Breaking changes` /
   `## Tests`, footer `Generated with [Claude Code](https://claude.com/claude-code)`).
3. `gh pr create --base <sourceBranch> --head <branch> --title "<title>" --body-file .kangentic/PR_BODY.tmp`.

If PR creation fails because one already exists, `gh pr view <branch>` and proceed to Step 5b.

## Step 5b - Link the PR to the task

1. Extract the PR URL and number from the `gh pr create` (or `gh pr view`) output.
2. Find the task with `kangentic_get_current_task` (pass the worktree cwd + the local branch).
3. Link it, by whether this is the task's first PR. Linking is required, not best-effort:
   `<branch>` (the PR head) differs from the worktree's local branch by design, so the board's
   branch-based auto-detection will not find this PR otherwise.
   - **The task's first PR:** call `kangentic_link_pr` with the task ID and PR number/URL.
   - **A second PR on the task** (Step 1.5.4 found the stored one `MERGED` or `CLOSED`): first
     call `kangentic_update_task` with the new `prNumber` and `prUrl`, then `kangentic_link_pr`
     with the task ID alone. `kangentic_link_pr` searches the task's stored number first, so
     without the update it re-links the finished PR even when given the new branch (task #103,
     PRs #109 then #110), and `/merge-pull-request` then resolves the finished PR too.

If the `kangentic` MCP is unavailable, do not abort: keep going with the PR work, and retry the
link once it reconnects. If it never returns this run, report the PR number prominently.

## Step 6 - Monitor checks until green

`gh pr checks <branch> --required --watch --fail-fast --interval 30`, Bash `timeout` at its max
(600000ms). Treat a non-zero exit while checks are pending as status, not a tool failure; re-run
the same `--watch` command if the timeout fires with checks still only pending. If `CLA Assistant`
is the only check registered, do not call that all-green: the `ci.yml` checks may not have
registered yet, so re-poll before concluding it is genuinely the only one.

**`--required` is load-bearing, do not drop it.** Without it the watch also waits on
`E2E Tests (Paired)`, which is advisory and cannot block a merge, and `--fail-fast` then aborts the
whole poll on a red check that blocks nothing. Measured on PR #28: the required gate went green at
04:06:15 and paired at 04:12:40, so an unfiltered watch spends **6m25 of dead wait on every PR**.

**15 check runs report** on a PR to `main` (9 from `ci.yml`, 5 from `e2e.yml`, 1 from
`cla.yml`). **Nine** of them are required as of this writing and are the only ones this watch
sees: `Lint (ESLint)`, `Type check (tsc)`, `Unit Tests (Vitest)`, `Component Tests (Jest)`,
`Native config (prebuild)`, `NSE crypto (swiftc)`, `Release counters (stores)`,
`E2E Tests (Maestro)`, and `cla`.
The rest are shard jobs and intermediate jobs that the thin gate checks already aggregate.

**Do not trust that list.** It is a sanity check for a human reading this file, nothing more. It
has been wrong three times in a single day: twice from renames, and once when
`Release counters (stores)` was promoted from advisory to required while an unrelated PR
was mid-flight - so a list written that morning was already wrong by the afternoon, through no
edit of its own. The step below reads branch protection over the API for exactly this reason, and
that comparison is what decides whether a PR is green.

### The watch can return green having seen only SOME of the required checks

`--watch` finishes when every **currently registered** check is done. It has no idea a required
check is still coming, and `E2E Tests (Maestro)` registers LATE: its job `needs` the APK build and
the smoke suite, so it does not appear for roughly ten minutes. Observed on PR #29: the watch
exited 0 with six required checks green, `Build (APK)` still running, and `E2E Tests (Maestro)`
not yet registered at all. Reporting all-green there would have been wrong.

So a returned watch is **not** the completion signal. Confirm the set before believing it, and run
the comparison as **one `jq` expression over two JSON documents**:

```
req=$(gh api repos/Kangentic/mobile/branches/main/protection/required_status_checks --jq '.contexts')
rep=$(gh pr checks <branch> --repo Kangentic/mobile --required --json name,state)
jq -n --argjson req "$req" --argjson rep "$rep" \
  '{required: ($req|length), green: ([$rep[]|select(.state=="SUCCESS")]|length), missing: ($req - [$rep[]|select(.state=="SUCCESS")|.name])}'
```

`missing: []` is the only green. A non-empty `missing` means those contexts have not registered
yet, or have not passed: re-run the watch.

**Do NOT implement this with `comm`, `diff`, or any sort-and-compare over text lines.** It was
written that way first and it was broken from the start, silently:

```
gh api ... --jq '.contexts[]'                    ends every line \n
gh pr checks ... --json name,state | jq -r ...   ends every line \r\n   (Windows)
```

So every name on one side carries a trailing carriage return, nothing compares equal, and
`comm -23` reported **seven of eight required checks missing on a PR where all eight were green**.
The monitor built on it waited forever on a finished PR.

`comm` on input not sorted in its own collation is unspecified, not merely offset, so the answer is
garbage rather than garbage in a predictable direction. Every case measured over-reported, which
fails safe: with a check genuinely absent it named that check **plus six that were fine**, which is
wrong in a way an operator cannot act on but does not merge anything. Do not lean on that. Nothing
here establishes it cannot under-report, and under-reporting reads as "no contexts missing" - a
false all-green, on the one comparison standing between `--admin` and a PR whose required checks
never ran.

Keep it inside `jq`, where the names are strings in a parsed document and line endings never enter
into it. `tests/unit/requiredChecksComparison.test.ts` executes the snippet lifted out of this file
and reproduces the `comm` failure alongside it.

This is the same trap as the `CLA Assistant`-only case above, one level up: absence reads exactly
like success, and only an explicit comparison tells them apart - so the comparison itself has to be
one that cannot quietly compare nothing.

**Then read the advisory check once, without blocking on it.** After the required watch returns
green, run `gh pr checks <branch> --json name,state,link` and pull out `E2E Tests (Paired)`. Report
its state in Step 8: green, red, or still running. If it is red, diagnose it through
`e2e-flow-doctor` per the rule above; never drive it green by weakening the job. If it is still
running, say so plainly rather than waiting for it.

**A CONFLICTING PR reports only `cla`, and it looks identical to "checks have not registered
yet".** GitHub cannot compute a merge ref for a PR with conflicts, and `pull_request` workflows
run from that merge ref, so `ci.yml` and `e2e.yml` never start at all. `cla.yml` still reports,
because it triggers on `pull_request_target`, which resolves against the base branch instead.

So the re-poll advice above has a floor: if only `cla` has reported after a couple of polls,
check `gh pr view <pr> --json mergeable,mergeStateStatus` before waiting any longer.
`CONFLICTING` / `DIRTY` means no amount of polling will help. Rebase onto `origin/main` and
force-push with `--force-with-lease`. This is easy to hit when another PR merges while yours is
in flight, which is exactly when you are least expecting the check list to be empty.

**A stacked PR reports green having run nothing.** `ci.yml` and `e2e.yml` both filter
`pull_request` to `branches: [main]`, so a PR whose base is another feature branch gets only
`cla`. If the base is not `main`, the PR checks are not the gate: dispatch it instead with
`gh workflow run ci.yml --ref <branch>` (and `e2e.yml`), watch those runs, and link them from the
PR so a reviewer can see the gate was exercised. Do not report all-green off a check list that
only contains `cla`.

## Step 6b - Build both platforms before handing off

**Neither build workflow is PR-triggered**, so every check above can be green while nothing has
ever been compiled for either platform. A PR that changes native config, a config plugin,
`app.config.ts`, `eas.json`, `package.json`, or anything under `plugins/` can pass the whole gate
and then fail the first real build. That is exactly how a broken config-plugin import shipped once.

**Dispatch only when the diff can actually break a build.** These are expensive and slow, and the
hazard they guard is native-config breakage, so run them when the diff touches any of:
`app.config.ts`, `plugins/**`, `package.json`, `package-lock.json`, `eas.json`, `targets/**`, or
`.github/workflows/build-*.yml`. A JS-only or docs-only diff skips both and says so in the report.
When in doubt, run them: a runner is free and a broken build found after merge is not.

**Dispatch AFTER Step 6's required checks are green, never alongside them.** These runs compete
with `e2e.yml` for the same free-tier runner pool, and the E2E emulator jobs are the ones that
suffer: on run 30305146576 the `E2E Tests (Paired)` job was eligible at 21:11 and did not start
until 21:29, an 18 minute queue, with both build workflows dispatched on the same branch at 21:02.
Other runs showed no gap, so this is contention rather than a guaranteed stall, but sequencing
costs nothing and removes it.

```
gh workflow run build-android.yml --ref <branch> -f profile=preview
gh workflow run build-ios.yml --ref <branch> -f target=simulator
```

- Get the run ids from `gh run list --workflow <file> --limit 1 --json databaseId,status`, then
  watch with `gh run view <id> --json status,conclusion,jobs`.
- **Budget roughly 11 minutes for Android `preview` and 30 for the iOS simulator**, running in
  parallel, so about half an hour in total. Measured, not estimated: run 30305149504 took 10m41
  and run 30305151823's `Simulator (unsigned compile check)` job took 30m31. An earlier version of
  this skill said "11 minutes" for iOS, which is off by 3x and invites treating a healthy run as a
  hang.
- **iOS `target=simulator`, never `device`.** A device build consumes signing material and is a
  release path, not a check. Leave `submit` alone entirely.
- The iOS simulator job also **launches** the app and uploads a screenshot, so this doubles as a
  runtime smoke test rather than only a compile check.
- Feed failures into the Step 7 auto-fix loop the same as any other check.

## Step 7 - Auto-fix loop (max 3 rounds, fully automatic)

For each failing or flaky check: pull the failure detail (`gh run view <run-id> --log-failed`),
classify (real regression vs broken test vs flaky test), fix with `Edit` or delegate to
`test-builder`, commit (conventional message via `.kangentic/COMMIT_MSG.tmp`), push
(`git push origin HEAD:<branch> --force-with-lease`), then return to Step 6. After 3
unsuccessful rounds, stop: report the classification and root cause per failing check, plus the
PR URL, and do not `--admin` bypass. The last line of that message, alone: `PR: blocked`. The task
stays in Testing for a person.

## Step 8 - Report (success)

Report the PR URL, branch name, commit count, and "All required checks green." Include:

- The two build runs from Step 6b with their conclusions, or say plainly that they were skipped
  and why. "All checks green" without a build run behind it overstates what was verified, because
  the PR gate does not build either platform.
- **`E2E Tests (Paired)`'s state**, read non-blocking in Step 6. Say green, red, or still running.
  Never fold it into "all green": it is advisory, so a green required gate proves smoke coverage
  only. A reader who wants the paired suite's verdict has to be told it separately.
- The last line of the message, alone, after the two items above: `PR: ready to merge`. On the
  board that moves the task to Merge, where `/merge-pull-request` merges it. Outside the Testing
  column nothing reads the line, so the user moves the task.

**Do NOT merge.** Merging is `/merge-pull-request`'s job.

## Outcome line

The Testing column's "On to Merge" row (`kangentic.json`) is a Text match: each time a turn ends
here, it reads the last line of your final message that still has a word in it, ignoring case,
punctuation and markdown, and moves the task to Merge only when that WHOLE line reads
`PR: ready to merge`. The same words anywhere else in the message never match, and anything
written after the line means no move. So the line is a contract, and this section and that row
change together (`tests/unit/boardTurnEndContracts.test.ts` fails when they drift):

- `PR: ready to merge` comes only from Step 8: Step 6's comparison returned `missing: []`, and
  both Step 6b build runs concluded success or were skipped because the diff touches none of the
  paths that step lists. `E2E Tests (Paired)` does not gate it. It is advisory, so Step 8 reports
  its state (green, red or still running) on a line above and prints the outcome line regardless.
- `PR: blocked` comes only from Step 7's stop after three rounds.
- Every other stop prints no outcome line. Each one still ends a turn, so the row still reads it
  and, finding no outcome line, leaves the task in Testing: the Step 0 typecheck or lint failure,
  a failed `gh auth status`, a detached HEAD, the Step 1 escalation (a diff unrelated to the task
  or genuinely half-written), the Step 3 rebase-conflict question, a push the lease rejects, and a
  turn that ends while a check watch or build run is still going. Main repo mode, the
  `/merge-back` fallback, prints none either. It opens no PR, so Merge would have nothing to merge.

A misjudged move cannot merge red CI: `/merge-pull-request`'s Step 2 re-reads `statusCheckRollup`
and refuses anything not green before it merges.

The `PR:` prefix marks a pull request outcome, shared with Merge's `PR: merged`. Code Review ends
on `Verdict: Ready`, and a separate token keeps each column's Text match readable on its own.

## Rules

**CRITICAL: No chained commands.** Every Bash call is exactly ONE command. Never `&&`, `||`,
`|`, `;`. Use `git -C <path>` in another directory. Conventional commit messages. No em-dashes
or `--` as punctuation.

**Never fork a side-check while this skill is active.** A `subagent_type: "fork"` inherits the
full conversation context and can pick up and independently execute the rest of this skill. To
check on a background agent, wait for its `<task-notification>` instead.
