# T3 inventory

This file records the status of every T3 tool, parameter and behavior that bstack names, on T3 0.1.19-nightly.20261231.7085 (commit `5a1954c53d`).
It was last checked on 2026-12-31 against the 2026-12-11 inventory of commit `55b977f806`, whose own baseline was commit `50647de014` of 2026-10-10.
A row that names a commit dated 2026-12-11 or later changed in the latest check.
Stable is v0.1.18, and everything below is in it unless a row says nightly.

Evidence comes from four places:
- `[snapshot]` is the live tool list in `t3/snapshot/`.
- `[probe <id>]` is a result in `t3/probes/results.json`, observed on both providers.
- A commit hash cites T3's source, and `audit-2026-12-11/` holds the two source audits with file and line citations.
- `[transcripts]` is the audit of bstack runs below.

## What bstack names

| Tool, parameter or behavior | Status | Evidence | bstack now |
|---|---|---|---|
| `delegate_task` `mode`, `title`, `clientRequestId`, `target`, `runtimeMode` | Unchanged. A Codex child no longer runs Fast unless asked (`0d192b7397`, 2026-12-28) | [snapshot] | Unchanged, and speed is still passed explicitly |
| `delegate_task` `isolation: "worktree"` | New (`25629a76a04`, 2026-10-14) | [probe writer-isolation], [probe worktree-followup] | Every writer that needs its own checkout |
| `delegate_task` `mode: "wait"` | Unchanged, at most 45 s | [probe native-vs-delegate]: timed out on a trivial child | Unused |
| Native subagents (`Agent`, `spawn_agent`) for same-provider children | T3's guidance now prefers them, except for a child named as `delegate_task` or given settings (`5f64c5eb299`) | [probe native-vs-delegate]: a native child's T3 calls act as the parent thread | Subagents stay `delegate_task` by name |
| `task_status` on a running child | Contradicted by its description and T3's guidance (`557db6cb4eb`) | `audit-2026-12-11/orchestration.md` §6.2 | Skills no longer call it mid-turn |
| `task_cancel` | Unchanged | [snapshot] | Relied-on guidance |
| `t3_thread_launch` for a worktree writer | Contradicted: T3's guidance limits launches to a thread the user asked for (`5f64c5eb299`) | `audit-2026-12-11/orchestration.md` §6.2 | Only for a base other than the parent's `HEAD` |
| `t3_thread_launch` `clientRequestId` | New (`888e444c1af`) | [snapshot] | Passed on every launch |
| `t3_thread_launch` `notifyOnCompletion` | New (`221c0da518`, 2026-12-11). Survives a server restart since `ce75d7a6a5` (2026-12-27, nightly) | [probe launch-notify] | `true` on every launch bstack waits for |
| `t3_thread_launch` `startFromOrigin: false` for independent work | Contradicted by T3's guidance | `audit-2026-12-11/orchestration.md` §6.2 | Left to T3's guidance, except no-prose's local condition commits |
| `t3_thread_wait` | Unchanged, at most 45 s. Superseded for a launched thread's first run by `notifyOnCompletion` | [probe launch-notify] | Only a later run in a launched thread |
| `t3_thread_send` to a finished child | Changed: starts a new task in the same thread and checkout | [probe worktree-followup] | Follow-ups to a stateful worktree child |
| `t3_thread_read` paging | Changed: newest page first (`59e64eef881`) | [probe native-vs-delegate] | `afterPosition: -1`, then `nextPosition` |
| `t3_thread_list` `includeSubagents`, `cursor`, `projectId` | Unchanged | [snapshot] | Unchanged |
| `t3_thread_search`, `t3_thread_interrupt` | Unchanged, `t3_thread_interrupt` adds `stop: true` | [snapshot] | pause-safely uses `stop: true` |
| `t3_pending_request_list`, `_read`, `_respond` | Removed, superseded by `t3_pending_request` with `action` (`ed44f251d89`) | [probe pending-request] | Contract row |
| A child's question | Wakes its parent; Codex children mostly refuse to ask a question their parent requested, so that probe is often INCONCLUSIVE on Codex | [probe pending-request] | Contract row; children never ask the operator (`worker.md`) |
| `update_scheduled_task` | Removed, superseded by `schedule_task` with `scheduledTaskId` (`ed44f251d89`) | [probe schedules] | autopilot-full, pause-safely |
| `schedule_task` as a fallback wait | Discouraged: its description says to schedule only when asked and to wait in the session (`9936bc57b2`, 2026-12-24) | [transcripts] 2026-12-31: 41 of 43 threads that watched a PR through babysit-pr after it reached odin on 2026-12-27 armed the backstop | babysit-pr, autonomous-run and autopilot-full keep their schedules |
| `schedule_task` `webhookUrl` | Narrowed: only the creating call returns it | `audit-2026-12-11/orchestration.md` §1 | make-bot-ui |
| `schedule_task` schedules, `{{body.path}}`, `signature.secretRef`, `list_scheduled_tasks`, `delete_scheduled_task`, `run_scheduled_task_now` | Unchanged | [snapshot], [probe schedules] | Unchanged |
| `request_secret`, `html_preview`, `html_render`, `preview_recording_start`, `preview_recording_stop` | Unchanged | [snapshot] | Unchanged |
| `watch_pull_request` wakes | Changed: once on merge or close unless this thread's own CLI did it (`7dceb76f4c`), plus finished-after-failure and awaiting-approval wakes | `audit-2026-12-11/pull-requests.md` Q2 | babysit-pr backstop reason corrected |
| `watch_pull_request` `until` | New (`28d96a2a49`) | [snapshot] | `until: "merged"` when the thread merges |
| `watch_pull_request` coverage | Widened: a conflict from before the watch (`6381d58313`, 2026-12-28), and a head with no checks under `until: "merged"` (`643eb761b2`, 2026-12-28). Still silent on the thread's own login, a queued check and a branch behind on GitHub | `pullRequestWatch.ts:235-547` | The babysit-pr backstop stays |
| `watch_pull_request` from a child | Unchanged: not in a child's tools | [probe writer-isolation] | Relied-on guidance |
| `link_pull_request` | `threadId` optional; `pull_request_create` and a shell `gh pr create` link automatically | [probe writer-isolation], `audit-2026-12-11/pull-requests.md` | Only a child's PR needs it |
| `link_pull_requests` | New (`01bd0a2702`) | [probe gh-stack] | Stack layers |
| `list_thread_pull_requests` on a `gh stack` stack | Changed: linked layers list as one native stack once T3 has read them | [probe gh-stack] | Contract fact |
| `pull_request_create` on an open PR's branch | Changed: joins that PR's native stack unless `stack: false` (`0b4ff48f24`, 2026-12-16) | [probe gh-stack] | `stack: false` for a PR into an integration branch |
| `gh pr create`, `view`, `ready`, `merge`, `gh run view`, `rerun`, `gh api` replies | Superseded by `pull_request_create`, `_read`, `_update`, `_merge`, `ci_logs`, `ci_rerun`, `pull_request_respond` (`5d05902ddd`, `f7041fabc8`). Contradicted by the nightly's guidance, which says to use them over forge CLIs (`de952225af`, nightly only) | [probe writer-isolation], [transcripts] | Switched (operator's call, 2026-12-11) |
| `pull_request_create` without `base` in a worktree child | Fails with "base invalid" | [probe writer-isolation] | Children pass `base` |
| `pull_request_merge` | Needs `expectedHeadSha`, refuses a draft, merge commit by default | [probe writer-isolation] | Passes `method` and `expectedHeadSha` |
| `pull_request_merge` on a stack layer | Fails with `stack: false`. `stack: true` lands the layer and every open layer below it, and refuses while one of them is a draft | [probe gh-stack] | `gh stack merge <pr> --yes` stays, per the operator's CLAUDE.md |
| `pull_request_merge` `settleThread` | New (`3dd4e409113`, 2026-12-29, nightly): `false` keeps the thread open after the merge | [snapshot] | Relied-on guidance |
| `gh stack init`, `submit`, `sync` | T3 now forms a stack from `pull_request_create`, but has no equivalent for `sync` or a restack | [probe gh-stack] | Unchanged |
| A merge or force-push asked of a child | A child refused a red merge as another agent's request | [probe writer-isolation] | Irreversible steps stay in the operator's thread |
| `/<name>` at the start of a Claude brief | Changed: now loads the user-only skill | [probe skill-loading] | Briefs still give the absolute path, because Codex loads nothing |
| Codex skill list location | Changed: `(file: rN/<name>/SKILL.md)` with a root legend; `$<name>` gives `<path>` with symlinks resolved | [probe skill-loading], [probe skill-invocation] | Contract fact |

## T3 capabilities no skill uses yet

| Capability | What it could replace |
|---|---|
| `outputSchema` on `t3_thread_launch` and `t3_thread_send`, with `t3_submit_output` | Report formats bstack asks for in prose: arena rationales, swarm results, owner reports. |
| `t3_thread_wait` `untilOutput`, `untilDelegatedWorkSettled` | Reading a launched worker's result out of its messages. |
| `t3_worktree_list`, `t3_worktree_status` | The discovery half of `worktree-audit.sh`; it omits detached verifier worktrees, so the audit stays. |
| `reviewPullRequest` on `t3_thread_launch` | Settling a Shipping verifier's thread by hand; T3 settles it when the PR merges, where settle-on-merge is on. |
| `t3_worktree_handoff` | A playbook that starts in the project root and should move into a worktree before it writes. |
| `t3_thread_organize` | The settle step in the operator's CLAUDE.md; T3 already settles `delegate_task` children itself. |
| `t3_queue` | pause-safely's zero-writes hold for a launched thread. |
| `t3_thread_transfer` | Pasting a large prior report into a fresh round's brief. |
| `pull_request_review` | Posting a proof-pass verdict as a real review instead of PR-body text. |
| `write_pull_request_guides`, `read_pull_request_guide` | Nothing: the guide lives in T3, not on GitHub, so autopilot-full's PR-body review guide stays. |
| `unlink_pull_requests` | Clearing merged layers from a long-lived thread. |
| Issue tools (`create_issue`, `comment_on_issue`, `set_issue_state`, `link_issue`) | `gh issue` steps in autopilot-full's intake. |

## Transcript audit

`node scripts/t3-transcripts.mjs --since 2026-10-10 --bstack --json` read 6,754 bstack transcripts: 4,467 Claude and 2,287 Codex.
They made 137,140 T3 calls, and 4,340 failed.

Most failures came from tools bstack does not name:
- 1,983 were `t3_background_wait` calls for background shells that had already ended.
- 1,468 were `preview_*`, `device_*` and `html_*` calls.
- 203 were `t3_submit_output` calls in turns that asked for no result.

Those come from T3's own guidance and the operator's CLAUDE.md, not from skills.
The failures bstack text caused or could prevent:
- 84 `t3_thread_send` calls that tried to steer or restart an idle thread. The contract now sends follow-ups only to a finished child, where the default mode starts a new task.
- 11 `pull_request_create` calls that named a `head` no local checkout held, or had no `base`. Children now pass `base`.
- 3 `delegate_task` calls that passed Claude's `effort` option to a Codex model. The contract already says to take the option id from `orchestrator_capabilities`.
- About 25 Codex attempts to call `t3_pending_request_list` or `update_scheduled_task`, the removed tools bstack still named, counted with `rg` because Codex records them only as a failed `exec` program. Some are this audit's own probes. The scanner counts them from now on.
- 365 `t3_thread_read` calls, mostly a Codex schema mismatch fixed upstream on 2026-10-23 and reads of threads that no longer existed.

In the 317 transcripts written since the nightly that tells agents to use T3's PR tools reached this machine (2026-12-10), bstack runs split between the skill and T3's guidance. A resumed session's transcript can also hold older calls, so these counts are an upper bound.
They ran `gh pr create` 54 times against 25 `pull_request_create` calls, `gh pr merge` 87 times against 24 `pull_request_merge` calls, and `gh run view` 47 times against 3 `ci_logs` calls.
Over the same days they made 51 native subagent calls against 835 `delegate_task` calls.
They also made 196 `t3_thread_launch` calls, each a worktree writer that T3's guidance would not launch, and 3,305 `t3_thread_wait` calls across the whole window.
