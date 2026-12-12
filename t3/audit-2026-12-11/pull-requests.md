# T3 Code PR, CI, issue and PR-watch surface vs bstack

Goal: re-audit bstack's PR-side harness facts against T3 Code 0.1.16-nightly.20261210.6030 (commit 55b977f806).
Baseline facts in bstack: probed at 50647de014 (2026-10-10), PR-watch read from source on 2026-11-13.
Stable v0.1.15 is 4a68c84103 (2026-12-07), an ancestor of 55b977f806 on main, so "in v0.1.15?" means "commit is an ancestor of 4a68c84103" (checked with `git merge-base --is-ancestor`).

Paths below are relative to /tmp/t3src-nightly unless they start with `skills/` or `T3-NATIVE.md` (bstack worktree).
Abbreviations: `tools.ts` = apps/server/src/mcp/toolkits/pullRequests/tools.ts, `handlers.ts` = the same folder's handlers.ts, `watch.ts` = apps/server/src/orchestration-v2/pullRequestWatch.ts, `reactor.ts` = apps/server/src/orchestration-v2/PullRequestWatchReactor.ts, `WatchService` = apps/server/src/pullRequest/PullRequestWatchService.ts.
"src" = read from source at 55b977f806. "inferred" = reasoned from code without a direct line. "probe" = needs a runtime observation.

## Table

| Tool | Parameter or behavior | Status at 55b977f806 | In v0.1.15? | Citation | Note |
|---|---|---|---|---|---|
| link_pull_request | name, `threadId?`, `url`/`repository`+`number`/`host` | unchanged name; `threadId` optional, default caller | yes | tools.ts:64-83, 338-350 | src. Links to `threadId` when given, else the calling thread (handlers.ts:883-915). bstack's "links to the calling thread" (T3-NATIVE.md:36) is true only by default: any thread the caller may write (McpToolAccess.writesThreads) can be named. |
| link_pull_request | result `next` for a delegated child | new | yes | tools.ts:227-228, handlers.ts:886-889 | src. A `subagent` thread gets "End your reply with: PR <full URL>, head <SHA>, checks and reviews <state>." |
| link_pull_requests | plural, `urls[]`, `threadId?` | new (01bd0a2702 2026-11-01) | yes | tools.ts:352-368 | src. No bstack skill names it. T3's injected guidance says to use it for several PRs and "every stack layer". |
| unlink_pull_request(s) | single, and plural by `states[]` | plural new (78aa0d5ca5 2026-11-01) | yes | tools.ts:370-400 | src. Unused by bstack. |
| list_thread_pull_requests | `threadId?`, `states?`, `cursor?`; result has `stack{kind native/derived, position, size}`, `chains[]`, `isDraft`, `baseBranch`, `headBranch`, `watching` | changed: paging (eb7e63a822 2026-11-13), `states` filter | yes | tools.ts:304-336, 402-419; handlers.ts:228-258 | src. Description now says "Not an end-of-work check." No head SHA in the result, so `gh pr view`/`pull_request_read` still gives heads. |
| watch_pull_request | hidden from `delegate_task` children | unchanged (e641761e2a 2026-10-25) | yes | tools.ts:444 (`hiddenFromSubagents`), McpInvocationContext.ts:214-218; WatchService:156-158 | src. Also refused when `threadId` names a subagent thread (`PullRequestWatchFromSubagentError`). The reactor ends any watch on a subagent thread (reactor.ts:582-589, reason `subagent`). |
| watch_pull_request | `threadId?` | unchanged | yes | tools.ts:66-70, 421-429; handlers.ts:467-492 | src. A top-level thread can arm a watch on another non-subagent thread it may write. |
| watch_pull_request | `until: "checks" \| "merged"` | new (28d96a2a49 2026-11-18) | yes | tools.ts:423-428; contracts threadPullRequest.ts:133-135; packages/shared/src/orchestrationV2PendingBackgroundWork.ts:424-431 | src. `checks` (default): thread shows Working only while checks run. `merged`: holds Working until merge, close or unwatch. bstack never passes it. |
| watch_pull_request | result `state` merged/closed, `checksState`, `snoozedUntil`, `next` | new (b076d8c8bf, ad2bdc76a5 2026-11-20/22; 5560cdce68 2026-12-10) | `snoozedUntil` next only: **nightly-only** (5560cdce68); rest yes | tools.ts:276-302; handlers.ts:478-486 | src. Watching an already-merged PR returns `state` and "nothing to watch". Checks already passing returns "no wake will come for them. Act on that now". |
| watch_pull_request | description: wakes "once on merge or close unless you did it via CLI" | changed (7dceb76f4c 2026-11-18 behavior; fe9baf8cbb 2026-11-20 copy) | yes | tools.ts:431-433; reactor.ts:560-578; watch.ts:511-536 | src. **Contradicts** T3-NATIVE.md:35 "a merge ends the watch without a wake" and skills/babysit-pr/SKILL.md:43 "never wakes you when someone else merges". |
| unwatch_pull_request | hidden from children; `threadId?`; returns `snoozedUntil` + `next` | changed (5560cdce68) | `snoozedUntil` **nightly-only** | tools.ts:446-458, 298-299 | src. |
| pull_request_create | push + open + link to caller | new (5d05902ddd 2026-11-18) | yes | tools.ts:714-739; handlers.ts:1216-1342 | src. Pushes the branch, opens via GitHub REST `POST /repos/{o}/{r}/pulls` (GitHubSourceControlProvider.ts:1226-1243), links to the **calling** thread with source `created` (handlers.ts:857-880, 1323). No `threadId` parameter. |
| pull_request_create | `draft?` | new | yes | tools.ts:723; GitHubSourceControlProvider.ts:1214, 1239 | src. Default is **not** draft. bstack must pass `draft: true`. |
| pull_request_create | `base?` | new | yes | tools.ts:722; GitManager.ts:3268, 2731-2793 | src. Omitted base resolves: `branch.<b>.t3-merge-base-ref` → `t3-merge-base` → legacy `gh-merge-base` → upstream branch if named differently → host default branch → remote default → `main`. Any branch can be passed. |
| pull_request_create | `head?` (another worktree's branch) | new (d7a0bf6323 2026-11-30) | yes | tools.ts:719; GitManager.ts:3518-3521 | src. |
| pull_request_create | `labels?`, `private?` | new (0c0b96545a 2026-11-30; e3f9db2447) | yes | tools.ts:724-728 | src. `private` fails on GitHub (no private-PR remote) per GitManager.ts openPrivatePullRequest. inferred for GitHub. |
| pull_request_create | push hooks need approval below Full access | new (c4d0e05d96 2026-11-25) | yes | handlers.ts:1255-1316 | src. A client that cannot ask skips hooks and says so in `note`. |
| pull_request_create | stack layer (gh stack native) | not supported | n/a | tools.ts:714-739 (no stack parameter) | inferred. Passing `base` makes a base-branch chain, which list_thread_pull_requests calls `derived`, not a GitHub native stack. |
| pull_request_read | `number?` default branch PR, `repository?`, `include[] body/checks/threads/comments/diff`, `includeResolved`, `cursor` | new (5d05902ddd; compact default e19193db45 2026-11-20) | yes | tools.ts:525-614, 665-686; handlers.ts:1141-1171 | src. Returns `headSha`, `mergeability`, `behindBy`, `autoMergeEnabled`, check counts, `unresolvedThreads`. No `threadId`: always the caller's project. |
| pull_request_list | `state`, `involvement all/reviewing/authored`, `query`, `limit≤100`, `cursor` | new | yes | tools.ts:688-707 | src. |
| pull_request_update | `title`, `body`, `ready`, `state open/closed`, `addLabels`, `removeLabels`, `requestReviewers` | new | yes | tools.ts:741-765; handlers.ts:1344-1399 | src. **No `base` field**, so no retarget. `ready:true` replaces `gh pr ready`. |
| pull_request_respond | reply/resolve/reopen a review thread, or PR comment | new | yes | tools.ts:767-785; handlers.ts:1400-1446 | src. |
| pull_request_review | `verdict comment/approve/request-changes`, line `comments≤50`, `expectedHeadSha` required to approve | new; head pin de8551b05a 2026-11-24 | yes | tools.ts:787-819 | src. |
| pull_request_merge | `expectedHeadSha` required, `method merge/squash/rebase/fast-forward`, `auto`, `stack` | new (5d05902ddd); `stack` 37f8a5325c 2026-11-18; stack auto 69d8f4217f 2026-11-23; result fix 46b51ce6d4 2026-12-02 | yes | tools.ts:821-848; handlers.ts:570-600, 1471-1497 | src. Omitted `method` sends GitHub `MERGE` (merge commit), not the repo's preferred method (GitHubPullRequestApi.ts:3018; stack: githubStackActions.ts:249). A merge-queue repo always enqueues via auto-merge (GitHubPullRequestApi.ts:3010-3015). `stack:true` merges this layer **and every open layer below** in one call with heads pinned; needs a GitHub native stack. Optional "remove agent credits" setting rewrites the merge body (GitHubPullRequestApi.ts:2988-3008). |
| ci_logs | `number?`, `check?`, `tailLines 1-2000` default 200 | new (f7041fabc8 2026-11-18) | yes | tools.ts:876-896; handlers.ts:1498-1510 | src. Default: failing checks of the PR's head. GitHub Actions jobs only; other checks return "not a GitHub Actions job" (GitHubPullRequestApi.ts:3095). Missing logs fall back to check-run output and annotations. |
| ci_rerun | `number?`, `check?` | new (f7041fabc8) | yes | tools.ts:898-913; handlers.ts:1511-1537; GitHubPullRequestApi.ts:869, 3205 | src. Actions only. Reruns failed jobs of a run (`rerun-failed-jobs`) or one job. Reopens the watch's check state so the thread stays Working. |
| write_pull_request_guides | up to 20 PRs, background run in a temp checkout | new (18656a3402 2026-10-11) | yes | tools.ts:491-506; handlers.ts:1046-1097; PullRequestReviewGuideService.ts:454-458 | src. Stored in T3's SQLite `pull_request_review_guides` (persistence/PullRequestReviewGuides.ts:47,72), shown in T3's PR Guide tab. Not posted to GitHub. Fails while Settings "review guides" is off. |
| read_pull_request_guide | read guide + run state + `stale` | new (18656a3402) | yes | tools.ts:480-489, 508-523 | src. Never starts a run. |
| forge tools (`pull_request_*`, `ci_*`) | hidden where the thread has no forge | new | yes | McpInvocationContext.ts:286-290 (`hiddenWithoutForge`) | src. **Not** hidden from delegated children. |
| shell `gh pr create` / `gh pr new` | auto-linked to the thread that ran it, source `created` | new (dca46e2b24 2026-10-25; 168bcd630c 2026-11-11) | yes | PullRequestSyncReactor.ts:285-310, 906-929; source-control-github/src/shared/definition.ts:134 | src. Parsed from command output URLs. bstack's "then `link_pull_request` at once" is still harmless (returns `alreadyLinked:true`). |
| shell `gh pr merge` / `gh pr close` / `gh stack merge` | ends the watch silently (no end wake) | new | yes | definition.ts:132; sourceControlDefinitions.ts:5-60; reactor.ts:308-317, 560-578, 926-964 | src. `gh stack merge` and bare `gh pr merge` name no number, so they count as "any" PR on that thread. A merge that lands later (`--auto`) is news and wakes. |
| injected `<pull_request_linking>` | "When pull_request_* tools are listed, use them, ci_logs and ci_rerun for PRs and checks, not forge CLIs, unless the user asks." | changed (de952225af 2026-12-09) | **nightly-only** | packages/provider-core/src/server/runtimeInstructions.ts:13-16 | src. **Contradicts** bstack's "`gh` is the forge" (T3-NATIVE.md:104-105, 135-137; babysit.md:6; shipping.md:5,8; opening-a-pr.md:13; autopilot-full.md:72; babysit-pr/SKILL.md:47,50,77,90). v0.1.15 text was softer: "prefer pull_request_* tools ... over forge CLIs; if the user asks for a CLI, use it." |
| injected `<pull_request_linking>` | "Delegated children never watch, even if the brief says babysit." / child's last line / "no sleep, loops, gh --watch, Monitor or ScheduleWakeup" / "Before handback, call unwatch_pull_request" | unchanged in substance | yes | runtimeInstructions.ts:14 | src. Agrees with babysit-pr. Its "no Monitor" line conflicts with babysit-pr/SKILL.md:60 only outside T3, which is out of scope. |
| task_cancel | "Stops ... its delegates, and its PR watches" | unchanged copy since 5f64c5eb29 2026-10-25 | yes | apps/server/src/mcp/toolkits/orchestrator/tools.ts:125 | inferred: legacy wording. Children cannot watch (above), and the reactor ends subagent-thread watches by itself. No watch code was found on the cancel path. |
| issues toolkit | list_issues, read_issue, create_issue, comment_on_issue, set_issue_state, link_issue, unlink_issue, list_thread_issues | new (0597b9edcd 2026-11-16 and follow-ups) | yes | apps/server/src/mcp/toolkits/issues/tools.ts:244-400 | src. Injected guidance: "call link_issue for each issue you take on or file, even via CLI" (runtimeInstructions.ts:15). No bstack skill names these. |

Other nightly-only changes on these paths (4a68c84103..55b977f806): 11da3d7c5b watching a PR by its new URL after a repo rename reuses its link; b59afcdcb0 GHES PR loading; 941072dbdc omit unrequested PR attribution; a420643d40 GitHub not-found errors name the account.
None changes a tool name, parameter or enum.

## Q2. PR-watch wake and end conditions at 55b977f806

Sweep: every 2 minutes (reactor.ts:58), plus host change feeds (reactor.ts:967-980); quiet PRs reread every 10 or 30 minutes (reactor.ts:63-65).

Wakes (watch.ts:17-30, 54-316; text 418-460):

- `checks-failed`: a check newly fails or is cancelled. Failures already present when the watch started are baselined and do not wake, unless CI was running at start (watch.ts:97-107).
- `checks-passed`: the gate passes, where the gate is the required checks, or all checks when none are required (watch.ts:146-183). Again when a new check name joins the gate. After required checks pass early, one more wake once the remaining optional checks settle (watch.ts:162-177).
- `checks-finished`: after a failure, one wake when every check has finished (e6d521012d 2026-11-20; watch.ts:184-205). **Not in bstack.**
- `checks-awaiting-approval`: a workflow waits for maintainer approval (`action-required`), once per head (watch.ts:107-109). **Not in bstack.**
- `remarks`: new comments or reviews whose author is not the PR viewer/author login (watch.ts:228-246). CodeRabbit "review triggered" acknowledgements are skipped (watch.ts:44-51; 5f506c4262 2026-11-23).
- `conflicting`: mergeability turns `conflicting` (watch.ts:256-259).
- `needs-rebase`: the host reports a required rebase (watch.ts:260-263; f5ca0f9427 2026-11-15, aimed at GitLab). **Not in bstack.**
- `merge-queue-removed`: removed from the merge queue without merging (watch.ts:271-282).
- `no-checks`: no check after 15 minutes on a new head, only on hosts with `checksAlwaysReport` (watch.ts:213-231).
- Merge or close: one wake naming the merge commit and who merged (watch.ts:511-536; reactor.ts:560-578), unless the thread's own shell command `gh pr merge|close` or `gh stack merge` ended it (silent end).

Ends:

- PR merged or closed (above), with or without a wake.
- `unwatch_pull_request`.
- 10 comment-only wakes in a row (watch.ts:11, 315), with a wake that says so.
- 8 consecutive read failures, or the server cannot use the host (reactor.ts:59, 368-382), with a wake that says so.
- Thread settled, handed off ("moved"), or a subagent thread (reactor.ts:582-589).
- A watched thread never auto-settles (ThreadSettlementService.ts:197-198), so "settles" only happens by a person or `t3_thread_organize`.

Thread status: the watch shows as background work. It holds the thread in Working while checks are pending, while `until:"merged"`, or until a merged PR's end wake is read (orchestrationV2PendingBackgroundWork.ts:410-433). A push (shell, PullRequestSyncReactor.ts:931-950) or `ci_rerun` (handlers.ts:1517-1534) reopens that hold.

Diff against T3-NATIVE.md:35:

| T3-NATIVE.md claim | At 55b977f806 |
|---|---|
| "a merge ends the watch without a wake" | **Wrong.** One wake on merge or close since 7dceb76f4c (2026-11-18), silent only when the thread's own CLI merged it. In v0.1.15. |
| "never wakes on ... a check stuck in the queue" | Still true for `pending`. But approval-gated workflows now wake once (`checks-awaiting-approval`). |
| "never wakes on ... a branch falling BEHIND" | True for GitHub BEHIND. `needs-rebase` wakes where the host reports rebase-required (GitLab). probe: whether GitHub ever sets `rebaseRequired`. |
| "never wakes on a comment from the thread's own GitHub login" | True (watch.ts:228-236). |
| "ends ... when its thread settles or is archived" | Settle, handoff and subagent end it (reactor.ts:582-589). Archive: no code found in reactor.ts. probe: archive a watched thread and check `list_thread_pull_requests.watching`. |
| list of wakes | Missing `checks-finished`, `checks-awaiting-approval`, `needs-rebase`, merge/close wake, comment-limit and unreadable end wakes. |
| (absent) | `until` parameter and Working hold semantics. |
| (absent) | `ci_rerun` and pushes keep the thread Working until checks are re-read. |

babysit-pr/SKILL.md:43 repeats the stale "never wakes you when someone else merges the PR" as a reason for the 30-minute backstop.
The backstop still covers own-login comments and stuck queued checks, which the watch does not report.

Delegated children (question 2, second half), all src:

- `watch_pull_request` / `unwatch_pull_request`: hidden from `delegate_task` children (tools.ts:444, 458) and refused for them (WatchService:156-158). Unchanged since e641761e2a (2026-10-25).
- `link_pull_request(s)`: callable by a child; links to the child's own thread unless `threadId` names another thread it may write. The result tells the child to report "PR <URL>, head <SHA>, checks and reviews <state>".
- `pull_request_create`, `pull_request_merge`, `pull_request_update`, `ci_*`: callable by a child (only `hiddenWithoutForge`). They act on the child thread's project and branch (`requireThread(..., undefined)`, handlers.ts:671, 1218). `pull_request_create` links to the **child** thread.
- inferred: nothing propagates a child's PR link to its parent; a grep of PullRequestSyncReactor.ts and threadPullRequests.ts for `subagent` found nothing. The parent must link the reported URL itself, which bstack already says (T3-NATIVE.md:105).
- A `t3_thread_launch` thread is top-level, so it can watch.
- `task_cancel`'s "PR watches" is wording from 5f64c5eb29 (2026-10-25), not a sign that children can watch now.

## Q3. bstack's `gh` uses vs T3 tools

| bstack use | Where | T3 tool | Difference | What T3 cannot do |
|---|---|---|---|---|
| `gh pr create --draft` then `link_pull_request` | opening-a-pr.md:13; automate-me:85; maintain-verification-skill:39; T3-NATIVE.md:105 | `pull_request_create` (`draft:true`, `base`, `head`, `labels`) | Pushes for you, links for you (caller thread), default **not** draft, base from T3/gh config then upstream then default branch, asks before running push hooks below Full access. `created:false` returns the existing open PR. | No native `gh stack` layer. No `threadId`, so a child links to itself. |
| `gh pr ready` (implied by "mark ready once") | opening-a-pr.md:13 | `pull_request_update ready:true` | Same effect. | - |
| `gh pr view --json title,body` / state, head SHA | proof-pass.md:9; T3-NATIVE.md:104; babysit-pr:90 | `pull_request_read` (`include:["body"]`) | Returns `headSha`, `mergeability`, `behindBy`, `autoMergeEnabled`, check counts, unresolved thread count. | Only PRs in a project T3 knows (caller's project for `number`). |
| `gh pr merge <pr> --merge` | autopilot-full.md:72; T3-NATIVE.md:137 | `pull_request_merge method:"merge"` | Needs `expectedHeadSha` (refuses if the head moved). Reads state back (`state` open = queued/auto). Merge queue repos always enqueue. | Omitted method is merge-commit, so a squash repo must pass `method`. |
| `gh pr merge <pr>` lone PR (shipping) | shipping.md:8 | `pull_request_merge` | As above. Merging via the tool wakes the watch once on merge; via CLI it ends silently. | - |
| `gh stack merge <pr> --yes --squash` | shipping.md:8; T3-NATIVE.md:135 | `pull_request_merge stack:true method:"squash"` | Merges this layer **and every open layer below** in one call, each pinned to its head. Uses GitHub `merge-async` with includeStack. | Not "one layer at a time" unless called on the bottom layer. No restack/rebase/sync, no `gh stack` create/push/submit. probe: whether `stack:false` on a native stack's bottom layer merges just that layer. |
| `gh stack` create/edit/rebase, `gh pr edit --base` | autopilot-stack.md:4,14; T3-NATIVE.md:135 | none | - | No retarget (`pull_request_update` has no `base`), no stack creation or restack. `gh stack` stays. |
| `gh pr checks` (pr-wait) | babysit-pr/scripts/pr-wait:333-339 | `pull_request_read include:["checks"]` | Gives check runs with status and `required`. | No ruleset read, no 10-second double read, no bot-gate logic. pr-wait stays the verdict. |
| `gh run view <run-id>` | babysit-pr/SKILL.md:47 | `ci_logs` | Tail of failing (or named) Actions job logs, 200 lines default, check-run annotations when the log is gone. | Non-Actions checks have no log. No run metadata (queued time). |
| `gh run rerun <run-id>` | babysit-pr/SKILL.md:47 | `ci_rerun` | Reruns failed jobs, or one named check; keeps the watch's thread Working. | Actions only. |
| `gh api ... --input <file>` reply to a review comment | babysit-pr/SKILL.md:77 | `pull_request_respond` (`reviewThreadId`, `body`, `resolved`) | Reply and resolve in one call. No shell interpolation risk. Thread ids come from `pull_request_read include:["threads"]`. | - |
| `gh api rate_limit` | babysit-pr/SKILL.md:50 | none | - | No rate-limit tool. |
| `gh pr list --author @me` | worktree-audit.sh:92 | `pull_request_list involvement:"authored" state:"all"` | Max 100 per page with cursor. | Script is shell; it cannot call MCP. Keep gh. |

Note on the injected guidance: at 55b977f806 (nightly only) T3 tells every agent to use `pull_request_*`, `ci_logs` and `ci_rerun` "not forge CLIs, unless the user asks".
Every bstack row above that says `gh` is now in direct tension with the injected system prompt on nightly.
bstack skills are loaded on the user's request, so an agent may treat them as "the user asks"; that is inferred, not settled.

## Q4. T3 tools no bstack skill names yet

- `link_pull_requests`: link many URLs in one call. Replaces a loop of `link_pull_request` per stack layer (opening-a-pr.md:13, shipping.md:5).
- `unlink_pull_requests`: unlink by state (merged, closed). Could replace manual cleanup in worktree-cleanup or Shipping's stop.
- `pull_request_create`: replaces `gh pr create --draft` + `link_pull_request` (pass `draft:true`). Not for stack layers.
- `pull_request_read`: replaces `gh pr view` for head SHA, body, state, checks, unresolved threads (proof-pass.md:9, shipping.md, babysit-pr Merging).
- `pull_request_list`: replaces `gh pr list` in agent prose (not in worktree-audit.sh).
- `pull_request_update`: `ready:true` replaces `gh pr ready`; `body` replaces `gh pr edit --body` (autopilot-full's review guide section edit).
- `pull_request_respond`: replaces babysit-pr's `gh api ... --input <file>` reply-and-resolve path.
- `pull_request_review`: approve/request-changes/comment with line comments, pinned to a head. Could carry a proof-pass verdict as a real review instead of PR-body text.
- `pull_request_merge`: replaces `gh pr merge --merge` (autopilot-full) and lone-PR merges with a head pin and read-back; `stack:true` could replace `gh stack merge` only where landing all lower layers at once is wanted.
- `ci_logs`: replaces `gh run view [--log]` in babysit-pr step 6 and CI triage.
- `ci_rerun`: replaces `gh run rerun` in babysit-pr step 6, and keeps the watch hold right.
- `watch_pull_request until:"merged"`: the owner that merges (Shipping, autopilot-full run PR) keeps its thread Working until the merge instead of dropping to the inbox after checks finish.
- `write_pull_request_guides` / `read_pull_request_guide`: a T3-side review tour stored locally and shown in T3's PR Guide tab. It does not replace autopilot-full.md:61's `## Review guide` PR-body section, because nothing reaches GitHub; it could complement it for an operator reviewing in T3. Needs the Settings toggle on.
- Issues tools (`list_issues`, `read_issue`, `create_issue`, `comment_on_issue`, `set_issue_state`, `link_issue`, `unlink_issue`, `list_thread_issues`): GitHub, Linear, Jira, GitCafe trackers. Could replace any `gh issue` or Linear handling in autopilot-full's ticket intake; the injected guidance asks agents to `link_issue` each issue they take on.

## Needs a probe

1. Archive vs watch: archive a thread with a watched PR, then `list_thread_pull_requests` on it; settled if `watching:false`.
2. GitHub `rebaseRequired`: watch a PR on a repo that requires linear history and push base ahead; settled if a "requires a rebase" wake arrives.
3. `pull_request_merge stack:false` on the bottom layer of a GitHub native stack: does GitHub merge only that layer, or refuse?
4. Does `gh stack` write `branch.<b>.gh-merge-base`? If so, `pull_request_create` without `base` picks the layer below. `git config --get branch.<layer>.gh-merge-base` after `gh stack` creates a layer settles it.
5. Whether an agent treats a bstack skill's `gh` instruction as "the user asks" under the nightly injected text: run Shipping on nightly and see which tool the agent calls.
6. `pull_request_merge` with no `method` on a repo that disallows merge commits: expect a host refusal.
