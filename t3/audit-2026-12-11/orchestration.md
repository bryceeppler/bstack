# T3 orchestration surface audit for bstack

Goal: re-audit bstack's T3 harness facts for the orchestration MCP tools and injected agent guidance, against T3 Code nightly 0.1.16-nightly.20261210.6030 (commit 55b977f806).
Baselines: stable v0.1.15 = 4a68c84103 (2026-12-07); bstack's last probe = 50647de014 (2026-10-10).
Scope: orchestration, threads, worktrees, schedules, secrets, html, preview recording, and injected guidance.
PRs, CI, issues and PR watches belong to the other delegate.

## How to read this

- Paths are relative to `/tmp/t3src-nightly` (= 55b977f806) unless prefixed.
  Short forms: `OT` = `apps/server/src/mcp/toolkits/orchestrator/tools.ts`, `TT` = `apps/server/src/mcp/toolkits/thread/tools.ts`, `PT` = `apps/server/src/mcp/toolkits/project/tools.ts`, `WT` = `apps/server/src/mcp/toolkits/worktree/tools.ts`, `C` = `packages/contracts/src/orchestratorMcp.ts`, `ST` = `packages/contracts/src/scheduledTask.ts`, `OI` = `packages/provider-core/src/server/orchestrationInstructions.ts`, `CA` = `apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts`, `OMS` = `apps/server/src/mcp/OrchestratorMcpService.ts`, `TLS` = `apps/server/src/orchestration-v2/ThreadLaunchService.ts`.
  bstack paths are relative to `/home/bryce/.t3/worktrees/bstack/t3-9f0b7436-00f247a46dd420fa`.
- **[src]** means read from source at the cited file:line.
  **[inferred]** means derived from code paths without a runtime check.
  **[probe]** means it needs a runtime observation, which is named.
- Commit history: 232 commits touch these paths between the probe and nightly.
  Only 13 are nightly-only (`git log 4a68c84103..55b977f806`), so almost every change below is already in v0.1.15.
- Tool name sets (every `Tool.make` under `apps/server/src/mcp`): 88 at the probe, 115 at stable, 115 at nightly.
  Nightly-only additions: `t3_thread_force_stop` (hidden from threads, CLI only) and `t3_thread_group` (Labs-gated).
  Removed since the probe, in my slice: `t3_pending_request_list`, `t3_pending_request_read`, `t3_pending_request_respond`, `update_scheduled_task`, `t3_queue_{list,read,edit,cancel,reorder,promote_to_steer}`, `t3_thread_configuration`, `t3_thread_fork`, `t3_thread_merge_back`, `t3_thread_transfers`.
  All removals are one commit: `ed44f251d89` 2026-10-26 "feat(server): cut T3's MCP tool schemas by a third and merge 18 tools into action tools (#25423)".

## 1. Status table

| Tool | Parameter or behavior | Status at 55b977f806 | In v0.1.15? | Citation | Note |
|---|---|---|---|---|---|
| `delegate_task` | name, `task`, `title`, `clientRequestId`, `mode: async\|wait` | unchanged | yes | OT:94, C:191-224 [src] | `mode: "wait"` is capped at 45 s by `timeoutMs` (C:211); a timeout does not cancel the child. |
| `delegate_task` | `target.providerInstanceId`, `target.model`, `target.options` | unchanged | yes | C:118-148 [src] | `options` accepts an array of `{id,value}` or a record (C:83-102), so bstack's `{"<effort id>": "<effort>"}` record decodes. `target` also accepts `environmentId` and `projectId` (linked env, `594f1ce2eb3` 2026-10-27). |
| `delegate_task` | `runtimeMode` | unchanged, guidance sharpened | yes | C:215-220 [src] | "Omit unless the user asks for a supervised child. Narrow modes pause for human approval, not read-only. Above yours is rejected." Matches bstack's "read-only in the brief, mode inherited". |
| `delegate_task` | `isolation: "shared" \| "worktree"` | **new** since probe | yes | C:199-204, OMS:3196-3265 [src] | Added by `25629a76a04` 2026-10-14 "feat(server): run delegated tasks in separate worktrees (#19102)". bstack names it nowhere. See section 2. |
| `delegate_task` | `role`, `interactionMode` | present, unused by bstack | yes | C:160-167, C:221 [src] | `role` enum: implementation, research, review, design, test, general. Existed at the probe. |
| `delegate_task` | tool description | changed | yes | OT:96 [src] | "Start one child agent with only `task`. No parent history. Separate checkout or PR per child: `isolation:'worktree'`. ... No secrets in `task`." |
| `orchestrator_capabilities` | `canRunChildTask` | unchanged | yes | C:724 [src] | Also `canRunCrossProviderChildTask` (C:725). |
| `orchestrator_capabilities` | default list is a shortlist, `search` param | changed | yes | OT:82, C:690-698 [src] | `680152e27b2` 2026-10-21 "agents get a short, current model list instead of a 55k-character catalog dump (#22889)". poteto-mode SKILL.md already says to `search` before calling a model missing. |
| `task_status` | name, `taskId` | unchanged | yes | OT:108, C:287 [src] | |
| `task_status` | when to call | **contradicted by tool description** | yes | OT:110 [src] | "Do not call it on a running task before its completion wakes you." (`557db6cb4eb` 2026-10-25 "running delegates tell agents to end the turn (#24887)"). "Reading it marks it delivered." bstack T3-NATIVE.md:65 and poteto-mode SKILL.md:89 allow `task_status` "when the result is needed mid-turn". |
| `task_status` / `task_cancel` | reach only tasks the caller created | unchanged, confirmed | yes | OMS:2006-2018 [src] | Error text: "Only the thread that delegated a task can check or cancel it." T3-NATIVE.md:33 is correct. |
| `task_cancel` | effect | widened | yes | OT:125 [src] | "Stops its running and queued turns, its delegates, and its PR watches, including later runs in its child thread." |
| `t3_thread_launch` | name, `title`, `message`, `projectId`, `runtimeMode`, `interactionMode` | unchanged | yes | PT:138-201 [src] | |
| `t3_thread_launch` | `workspaceStrategy.type` `worktree` / `existing_worktree` / `root`, `worktreePath`, `baseRef`, `branch`, `startFromOrigin` | unchanged | yes | `packages/contracts/src/orchestrationV2.ts:879-902` [src] | New optional `repositories` on `worktree` (tracked Git folders of a multi-repo project). `branch` on `worktree` is optional: omitted means a generated `t3/<8 hex>` branch that an LLM then renames (TLS:731-768) [src]. |
| `t3_thread_launch` | `modelSelection` with `instanceId` | unchanged semantics, advertised schema changed | advertised shape nightly-only | PT:153, C:107-116 [src] | Nightly `406d897f0f` 2026-12-10 "model overrides tell agents they need instanceId (#52562)" advertises `{instanceId, model, options}`; stable typed it as `ModelSelection`, which already decoded `instanceId` (and legacy `provider`). T3-NATIVE.md:67 "`instanceId`, not `providerInstanceId`" holds in both. |
| `t3_thread_launch` | idempotency | **changed**: now has `clientRequestId` | yes | PT:177, PT:142 [src] | `888e444c1af` 2026-10-27 "t3_thread_launch takes clientRequestId (#16654)". The probe-era guidance "has no idempotency key; inspect `t3_thread_list` before retrying" is gone (`5f64c5eb299`). bstack sets no `clientRequestId` on launches. |
| `t3_thread_launch` | `scratch`, `generateTitle`, `attachments`, `outputSchema` | new | yes | PT:145-176 [src] | `outputSchema` pairs with `t3_thread_wait untilOutput` and `t3_submit_output`. |
| `t3_thread_launch` | when to use | **contradicted by injected guidance** | yes | OI:19 [src] | "make new top-level threads, only when the user asks for a new thread. 'Subagent', 'delegate', and 'parallel' never mean one." (`5f64c5eb299` 2026-10-25). bstack launches threads for every worktree writer. See section 6. |
| `t3_thread_launch` | `startFromOrigin` default for independent work | **contradicted by injected guidance** | yes | OI:19, PT:160 [src] | Guidance: independent work uses `remote/branch` (e.g. `origin/main`) with `startFromOrigin: true`; `false` only for required unpublished commits or stacked work. bstack T3-NATIVE.md:67 and arena/no-prose/swarm hard-code `startFromOrigin: false`. |
| `t3_thread_send` | name, `threadId`, `message`, `mode` | unchanged | yes | OT:292, C:588-607 [src] | |
| `t3_thread_send` | to a finished delegate child | **changed** | yes | OT:294 [src] | "A send to a finished child thread starts a fresh task and returns its `taskId`." Injected guidance still forbids it for review rounds (OI:16). |
| `t3_thread_send` | `freshContext`, `outputSchema` | new | yes | C:593-604 [src] | `freshContext` = `/clear` (`99e361e4153` 2026-11-05). `outputSchema` (`2770bf3c61c` 2026-11-20). |
| `t3_thread_send` | blocked on a question | changed, nightly-only | **no** | C:226-232 [src] | `f0a7b208fa` 2026-12-09: a send to a thread waiting on a question is refused and points to `t3_pending_request`. |
| `t3_thread_wait` | name, `threadId`, `runId`, `timeoutMs` | unchanged, bounded | yes | OT:305, C:620-640 [src] | Default 30 s, max 45 s. "On timeout, with `next` end your turn; without, call again." |
| `t3_thread_wait` | `next` (end the turn) | **only for an owned delegated task** | yes | OMS:4071-4122 [src] | `next` is set only when the waited thread is the caller's own app-owned delegated task. A `t3_thread_launch` thread never gets `next`, so a wait on one is a chain of 45 s calls [inferred]. |
| `t3_thread_wait` | `untilDelegatedWorkSettled`, `untilOutput` | new | yes | C:627-638 [src] | `594f1ce2eb3` 2026-10-27; `2770bf3c61c` 2026-11-20. |
| `t3_thread_read` | `view: "activity"`, `itemId`, `textOffset`, `nextPosition`, `hasMore`, `thread.worktreePath` | all present | yes | C:476-586, C:514 [src] | |
| `t3_thread_read` | page order | **changed: newest first by default** | yes | OT:262, OMS:3892-4010 [src] | `59e64eef881` 2026-11-13 "t3_thread_read returns the newest items and fits in agent context (#33428)". A call without `afterPosition` returns the newest page; to read from the start pass `afterPosition: -1`, then `nextPosition`. Older pages: `beforePosition = earlierPosition`. bstack's "follow `nextPosition` until `hasMore` is false" from a default first call reads only the newest page [inferred from OMS:3892, 4008-4010]. |
| `t3_thread_read` | reading a child's result | behavior | yes | OT:262 [src] | "Reading a child's final result marks it delivered." |
| `t3_thread_list` | `includeSubagents`, `cursor`, `projectId` | unchanged | yes | C:387-401 [src] | New: `allProjects`, `statuses`, `titleContains`, `settled`, `snoozed`, `limit` (max 100). |
| `t3_thread_list` | no worktree field | still true | yes | C:425-464 [src] | Items now carry `pendingBackgroundTasks`, `waitingForInput`, `blockedOnThreadWait`, `pullRequests`, `group`. T3-NATIVE.md:107 is still correct. |
| `t3_thread_search` | name, bounded | unchanged | yes | TT:215-241 [src] | "Skips subagent threads. `projectId`: one project, else yours, else all outside a thread. Not exhaustive." |
| `t3_thread_interrupt` | name, `threadId`, `runId` | unchanged | yes | OT:319-329, C:655-668 [src] | Description: "Interrupt a top-level thread's running turn ... For a delegate, use `task_cancel`." New `stop: true` acts like the Stop button: interrupts, holds the queue, ends PR watches, stops delegated tasks (C:659-665). |
| `t3_pending_request_list` / `_read` / `_respond` | three tools | **removed, superseded** | yes | TT:149-172 [src] | Merged into `t3_pending_request` by `ed44f251d89` 2026-10-26. See section 4. Named in T3-NATIVE.md:109. |
| `schedule_task` | `{type:"interval", everyMs}` | unchanged, min 60000 | yes | ST:215-227 [src] | |
| `schedule_task` | `{type:"fixed_time", timeOfDay, weekdays}` | unchanged | yes | ST:33-45 [src] | `weekdays` 0 = Sunday; default every day. |
| `schedule_task` | `{type:"once", runAt}` | new | yes | ST:66-74 [src] | `4ac97be2b6` 2026-10-31. ISO date-time with offset. |
| `schedule_task` | `{type:"webhook"}`, `signature.secretRef` | unchanged, extended | yes | ST:181-205 [src] | Signature needs `header`, `encoding` (hex/base64), `prefix`, plus `secret` or `secretRef`. New `dedupe` (`2ebe280e56`), `filters` (`0c85b0d997`), `maxDeliveryAgeMinutes`. |
| `schedule_task` | `{{body.path}}` placeholders | unchanged, extended | yes | ST:203 [src] | Also `{{headers.name}}`, `{{query.name}}`, `{{body}}`, `{{request}}`. |
| `schedule_task` | `webhookUrl` | **narrowed** | yes | C:924-929, OT:180 [src] | Returned only on creation, and only with T3 Connect and run permission. Lists and updates omit it; Settings shows it. make-bot-ui SKILL.md:30 says missing means "no T3 Connect tunnel" only. |
| `schedule_task` | update an existing task | **new role** | yes | C:900-907, OT:180 [src] | `scheduledTaskId` updates only given fields; `enabled=false` pauses. `ed44f251d89`. |
| `schedule_task` | `bindToCurrentThread`, `freshSession` | defaults stated | yes | C:883-895 [src] | Unset `bindToCurrentThread` is true in the caller's own project, false otherwise; updates keep it. |
| `update_scheduled_task` | whole tool | **removed, superseded by `schedule_task` + `scheduledTaskId`** | yes | OT:178-189 [src] | `ed44f251d89` 2026-10-26. `OrchestratorMcpUpdateScheduledTaskInput` still exists in C:955-966 with no tool using it. Named in T3-NATIVE.md:37, autopilot-full.md:90, pause-safely.md:5. |
| `delete_scheduled_task` | `scheduledTaskId` | unchanged | yes | OT:205-215, C:1128-1131 [src] | "To pause instead, use `schedule_task` with `enabled=false`." |
| `list_scheduled_tasks` | `projectId`, `scheduledTaskId` | unchanged | yes | OT:191-203, C:937-945 [src] | Nightly-only `81fb207778` 2026-12-10 leaves out `prompt` unless one task is named. "In a scheduled run, do not call this to find your task." |
| `run_scheduled_task_now` | name, param `taskId` | unchanged | yes | TT:243-263 [src] | The param is `taskId`, not `scheduledTaskId`, as at the probe. "Needs a full-access or default caller." "Success means started, not finished." |
| `request_secret` | `secretRef` | unchanged, extended | yes | OT:217-230, C:992-1057 [src] | New `delivery: "file"` (owner-only file, deleted after 24 h), multi-field `fields`, `value` for a secret pasted in chat, `url`. `secretRef` is one-use. `alwaysLoad` on Claude (OT:229). |
| `html_preview`, `html_render` | names | unchanged | yes | `apps/server/src/mcp/toolkits/html/tools.ts:28`, `:77` [src] | Guidance changed, see section 6. |
| `preview_recording_start` / `_stop` | names | unchanged | yes | `apps/server/src/mcp/toolkits/preview/tools.ts:213`, `:227` [src] | |
| `t3_thread_organize` | name, actions | unchanged | yes | TT:36-66 [src] | Actions: pin, unpin, snooze, unsnooze, settle, unsettle, archive, unarchive, mark_unread. "Settling this thread applies at turn end." No bstack skill names it (only the operator's global CLAUDE.md does). |
| T3-NATIVE.md:29 | "A `delegate_task` child runs in the parent thread's workspace" | **now conditional** | yes | C:199-204 [src] | True only for `isolation: "shared"` (the default). |
| T3-NATIVE.md:34 | delegate child cannot `watch_pull_request`; launched thread can | unchanged | yes | `apps/server/src/mcp/toolkits/pullRequests/tools.ts:431-458`, `McpInvocationContext.ts:214-218` [src] | Only `watch_pull_request` and `unwatch_pull_request` carry `hiddenFromSubagents`. (Detail is the PR delegate's slice.) |
| T3-NATIVE.md:37 | "`update_scheduled_task` with `enabled: false` pauses one" | **wrong tool** | yes | OT:180 [src] | Use `schedule_task` with `scheduledTaskId` and `enabled: false`. |
| T3-NATIVE.md:67 | "`delegate_task` children share the parent's checkout ... A writer that needs its own tree is a `t3_thread_launch` thread" | **superseded** | yes | C:199-204, OT:96, OI:12 [src] | `isolation: "worktree"` gives a delegate its own checkout and branch, with completion wakes. |
| T3-NATIVE.md:107 | `t3_thread_read` pagination recipe | **broken by default order** | yes | OT:262, OMS:3892 [src] | Needs `afterPosition: -1` first. |
| T3-NATIVE.md:109 | pending-request tools | **removed** | yes | TT:149 [src] | Use `t3_pending_request` actions. |

## 2. `delegate_task` with `isolation: "worktree"`

What it creates, all [src] unless marked:

- **Base commit.** The parent checkout's `HEAD` (`git rev-parse HEAD` in `parent.thread.worktreePath ?? project.workspaceRoot`), OMS:3222-3232.
  If the parent's branch still points at that commit, `baseRef` is the branch name; otherwise it is the commit SHA (OMS:3249-3263).
  `startFromOrigin: false` always (OMS:3262), so no fetch.
  For a non-Git project folder, each tracked repository starts from the parent's branch or `HEAD` (OMS:3197-3221).
  It refuses when the parent checkout is in a repository other than the project's (OMS:3236-3246).
- **Branch.** No `branch` is passed, so `TLS:731-747` generates `t3/<8 hex>` (`packages/shared/src/git.ts:111-118`, prefix `t3` at `:15`), or a static-prefix name when the project's branch naming mode is `static`.
  With a first message, an LLM rename starts in parallel (TLS:756-768), so the final branch name is generated from the task [src].
  If a `t3` branch already exists, nested `t3/...` names flatten to `t3-<hex>` (TLS:836-855).
- **Path.** Under the worktrees directory, default `<T3 base dir>/worktrees` (`apps/server/src/config.ts:169`), configurable in Settings → Worktrees (`apps/server/src/worktreesDirectory.ts:12-23`).
  On this machine that is `~/.t3/worktrees/<project>/t3-<hex>-<hex>` [inferred from this worktree's own path].
- **Uncommitted edits.** Not copied: "Uncommitted edits stay out." (C:202).
- **Setup.** The same launch preparation as a `t3_thread_launch` worktree: fetch (skipped), checkout, submodules, project setup script (TLS:674-686) [src].
- **Cleanup.** The worktree and branch are removed only when preparation fails or is cancelled before the workspace is recorded (TLS:1266-1295).
  No server code removes it when the task completes, is cancelled later, or its thread is deleted [inferred: `removeWorktree` appears only in TLS, `WorktreeMcpService.ts:340` (handoff rollback) and `ws.ts:4272` (user action)].
  `t3_worktree_handoff`'s description says "The worktree stays after the thread is deleted" (WT:30).
- **Retry.** A retried accepted delegation (`clientRequestId` replay) does not make a second worktree (OMS:3199, 3222 `!isRetryOfAcceptedDelegation`).

What such a child can do:

- **Push.** Yes, as far as its inherited runtime mode lets it run `git push` [inferred: no code restricts git for children].
- **Open a PR.** Yes: a child's MCP session has the `pull-requests` capability like any thread (`apps/server/src/mcp/McpSessionRegistry.ts:139-145`), and only the watch tools are hidden from children.
  The injected `<pull_request_linking>` block tells it to link the PR and end with `PR <url>, head <SHA>, checks and reviews <state>` (`packages/provider-core/src/server/runtimeInstructions.ts:14`).
- **Watch a PR.** No: `watch_pull_request` and `unwatch_pull_request` are `hiddenFromSubagents` (`pullRequests/tools.ts:444`, `:458`), and the guidance says "Delegated children never watch, even if the brief says babysit." The parent watches.
- **Completion.** Wakes the parent like any async delegate (`completionWake: "always"`, OMS:3290-3293), and `task_cancel` stops it.

Compared with `t3_thread_launch` + `workspaceStrategy: {type: "worktree"}`:

| | `delegate_task` `isolation:"worktree"` | `t3_thread_launch` worktree |
|---|---|---|
| Base | parent `HEAD` (branch or SHA), never fetched | any `baseRef`, `startFromOrigin` chosen |
| Branch | generated `t3/<hex>`, then LLM-renamed | caller's `branch`, or generated if omitted |
| Owner | child of the caller; `task_status`, `task_cancel` | top-level thread; `t3_thread_send`, `t3_thread_interrupt` |
| Completion | wakes the parent | no wake; `t3_thread_wait` returns at most every 45 s with no `next` [inferred, OMS:4092-4122] |
| PR watch | cannot | can |
| Follow-ups | a new `delegate_task`; a `t3_thread_send` to the finished child starts a new task (OT:294) | `t3_thread_send` to the same thread |
| Guidance allows | always, for "a separate checkout" (OI:12) | only when the user asks for a new thread (OI:19) |

**Needs a probe:** whether the LLM rename lands before the child's first git command, i.e. whether `git branch --show-current` inside the child returns `t3/<hex>` or the renamed branch, and whether the parent can read the final name from `t3_thread_read` → `thread.branch`.

## 3. Native subagents

Injected text [src]:

- Claude and Codex both get `OI:12` when native subagents are allowed: "Subagents: use your native tool when the child uses your provider, a model it offers and no settings beyond yours (Claude `Agent`, `run_in_background:false`; Codex `spawn_agent`, then wait). Use `delegate_task` for another provider's model, user-asked settings, a separate checkout (`isolation:"worktree"`), or `delegate_task` by name. A native type on another provider's model counts too. Background agent: `delegate_task`, never a background `Agent`."
- Without native subagents (`OI:13`): "Use `delegate_task` for subagents, including when the child uses your provider and model. Set `isolation:"worktree"` for a separate checkout."
- Claude always gets the native-subagents variant: `CA:2900` appends `T3_CODE_ORCHESTRATION_INSTRUCTIONS`, built from `t3CodeOrchestrationSections()` with the default `nativeSubagents = true` (OI:5, OI:35).
- Codex gets the native variant unless ChatGPT subscription sharing is on: `apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts:1021` `nativeSubagents: input.subscriptionSharing !== true` (`09e4c7c6366` 2026-11-26).
- History: the native-first rule arrived in `5f64c5eb299` 2026-10-25; "never a background `Agent`" in `9bcf75335f9` 2026-11-02. The probe-era text said "Prefer native subagent tools for same-provider work only when they support the chosen model."

Whether native children get T3 MCP tools:

- **Claude `Agent`.** T3 adds no separate MCP session for a native subagent.
  The only T3 hook for them is `SubagentStart`, which injects browser and device guidance only, not the orchestration block (CA:2703-2712, CA:2911-2930) [src].
  Access is checked per provider session: `isLiveCallerShell` accepts a thread with an active run *or a pending background subagent* (`apps/server/src/mcp/threadAccess.ts:235-247`), with the comment "Background subagents retain credentials until provider exit" [src].
  So a native subagent that calls T3 tools uses the parent's bearer and acts as the parent thread [inferred].
  Whether Claude Code exposes the parent's `mcp__t3-code__*` tools to a subagent at all is Claude Code behavior, not T3 code.
  **Needs a probe:** in a Claude thread, run a foreground `Agent` that calls `mcp__t3-code__t3_worktree_status` and report whether the call succeeds and which `threadId` it reports.
- **Codex `spawn_agent`.** T3 sees `collabAgentToolCall` items (`CodexAdapterV2.ts:6342-6357`) but configures no MCP session for the spawned agent [src].
  **Needs a probe:** in a Codex thread, `spawn_agent` a child that calls `orchestrator_capabilities` and report whether the tool exists for it.
- **`delegate_task` children.** Get their own MCP session with the same capabilities as a top-level thread (`orchestration`, `worktree`, `pull-requests`, `issues`, plus preview/device/background-wait as available), flagged `subagent: true` (`apps/server/src/orchestration-v2/ProviderSessionManager.ts:759-786`, `McpSessionRegistry.ts:131-146`) [src].
  The flag hides only the two watch tools.
  They receive the full orchestration guidance too, including "As a subagent or child, do the work yourself. Start no subagents unless your task says to." (OI:18).
- **`t3_thread_launch` threads.** Ordinary top-level threads: `subagent` false, full tool set, watches allowed [src, ProviderSessionManager.ts:772-773].
- **What decides tool visibility** [src]: capabilities per session (`McpInvocationContext.ts:21-30`), and per-tool `EnabledWhen` predicates (`McpInvocationContext.ts:214-290`): `hiddenFromSubagents` (watch tools), `hiddenFromOutsideClients` (`delegate_task`, `task_status`, `task_cancel`, `request_secret`, `create_threads`, `t3_submit_output`, worktree handoff/status), `hiddenWithoutBackgroundWait`, `hiddenFromThreads` (`t3_thread_force_stop`), `hiddenWhileLinksOff`, `hiddenWhileThreadGroupsOff`.
  Deferring ACP clients list only `orchestrator_capabilities`, `delegate_task`, `task_status`, `tool_search` up front (`McpToolExposure.ts:9-16`).
  Claude Code defers MCP tools behind its own ToolSearch; T3 marks `t3_background_wait` and `request_secret` `anthropic/alwaysLoad` (OT:175, OT:229).

## 4. Replacements

`t3_pending_request` replaces `t3_pending_request_list`, `t3_pending_request_read`, `t3_pending_request_respond` (TT:132-172, `ed44f251d89`) [src]:

```
t3_pending_request {
  action: "list" | "read" | "respond",
  environmentId?: <linked env>,
  threadId?: <thread>,            // omit for this thread
  requestId?: <RuntimeRequestId>, // read, respond
  answers?: ProviderUserInputAnswers // respond
}
list    -> { requestIds: [...] }          // questions only; approvals are not listed
read    -> { requestId, questions: [{id, header, question, options[{label, description, value?, preview?}], multiSelect?, allowCustomAnswer?, initialAnswer?, required?}] }
respond -> dispatch result                // cannot approve a permission request
```

`t3_thread_read` → `thread.pendingQuestionRequestIds` lists live question ids (C:525-526), and `delegate_task` / `task_status` results carry `hasPendingQuestion` and `pendingApproval` (C:270-279).

`schedule_task` with `scheduledTaskId` replaces `update_scheduled_task` (C:900-907, OT:178-189, `ed44f251d89`) [src]:

```
schedule_task {
  scheduledTaskId?: <id>,            // present = update only the given fields
  prompt?: string,                   // required on create
  schedule?: {type:"interval", everyMs>=60000}
           | {type:"fixed_time", timeOfDay:"HH:MM", weekdays?: [0..6]}
           | {type:"once", runAt: "<ISO with offset>"}
           | {type:"webhook", signature?: {header, encoding:"hex"|"base64", prefix, secret? | secretRef?} | null,
              maxDeliveryAgeMinutes?, dedupe?: {replayKey?, coalesceKey?, coalesceWindowSeconds?}, filters?: [...]},
  title?, enabled?, bindToCurrentThread?, freshSession?, projectId?, environmentId?, clientRequestId?
}
```

Pause: `schedule_task {scheduledTaskId, enabled: false}`. Delete: `delete_scheduled_task {scheduledTaskId}`.

## 5. T3 tools in this slice that no bstack skill names

| Tool | What it does [src] | bstack machinery it could replace or simplify |
|---|---|---|
| `delegate_task` `isolation:"worktree"` | Delegate in its own new checkout and branch off the parent `HEAD`, with completion wakes (section 2). | Most `t3_thread_launch` worktree writers: arena code candidates, interrogate, no-prose replicates, swarm non-default-branch workers, figure-it-out and visual-parity fan-out. Removes the `t3_thread_wait` polling and the "commit first" dance stays. Does not fit work that needs a non-`HEAD` base or `startFromOrigin`, or a thread that watches its own PR (autopilot-full owners). |
| `t3_thread_wait` `untilDelegatedWorkSettled` / `untilOutput` | Wait for a thread's delegated work, or for its typed `output` (C:627-650). | arena's "wait, then `t3_thread_read` for the worktree path". With `outputSchema` on launch/send, a worker's report comes back as JSON instead of being scraped from messages. |
| `t3_submit_output` + `outputSchema` | A turn returns a JSON result checked against a schema (TT:265-276, C:599-604). Enabled only for threads (`hiddenFromOutsideClients`). | Report formats bstack asks for in prose (arena rationale, swarm results, autopilot-full owner reports). The operator's CLAUDE.md already uses it for Brain-launched threads. |
| `t3_worktree_list` | Branch refs with `worktreePath` for a thread's workspace; detached worktrees are left out (WT:63-87, `packages/contracts/src/git.ts:85-94`). | The discovery half of `worktree-audit.sh`. It cannot replace the audit: no size, merge state, dirty state or thread activity, and it omits detached worktrees, which poteto-mode's verifiers create. |
| `t3_worktree_status` | This thread's worktree path, branch, project root, `startFromOrigin` default (WT:44-61). | `git rev-parse --show-toplevel` / branch checks at the start of a playbook. Small win. |
| `t3_worktree_handoff` | Move this thread into a new worktree on a new branch, runs setup, continues with `continuationPrompt` (WT:28-42). | Session-pickup or bug-fix starts that run in the project root and should move into a worktree before writing. |
| `t3_thread_organize` | Pin, snooze, settle, archive, mark unread (TT:36-66). | The operator's "settle each child thread" rule; worktree-cleanup's "pinned set wins" check could read `pinned` from `t3_thread_list` instead of asking. |
| `create_threads` | Up to 20 top-level threads in the caller's checkout, no workspace override (OT:232-244, C:314-321). | Nothing; guidance limits it to user-asked threads and it shares one checkout. |
| `t3_queue` | List, read, edit, cancel, reorder, promote-to-steer a thread's queued messages (TT:104-136). | pause-safely's "zero-writes hold" for a launched thread could cancel or hold its queued messages instead. |
| `t3_thread_configure` | Read or set a thread's provider, model, options (TT:175-186). | Re-launching a thread just to change its model in a fix round. |
| `t3_thread_update` | Rename or regenerate a thread title (OT:275-290). | None needed. |
| `t3_thread_transfer` | Fork a thread's context into a new thread, merge context back, list transfers (TT:188-213). | "Fresh subagent with the prior report" when the prior context is large; merge_back could replace pasting a child's findings into the parent. |
| `t3_thread_handoff` | Move this thread to a linked machine (OT:344-356). | Nothing in bstack today. |
| `t3_workflow_stop` | Stop a running Claude Workflow in a thread by coordinator `subagentId` (OT:136-149). | Nothing; bstack does not run Workflows. |
| `t3_thread_interrupt` `stop: true` | Stop-button semantics: interrupt, hold queue, end watches, stop delegates (C:659-665). | pause-safely's "zero-writes hold or `t3_thread_interrupt`" step for a launched thread. |
| `t3_background_wait` | Keeps the thread Working while a background shell or Monitor runs; `needsUserAction` (nightly-only `29426f3f6a`) marks a user-gated wait (OT:151-172). | Any bstack step that starts a background shell and ends the turn. |
| `orchestrator_capabilities` `search` | Search the full model catalog (C:690-698). | Already used by poteto-mode SKILL.md. |

## 6. Injected guidance at 55b977f806

### 6.1 The blocks

All orchestration text lives in `OI`.
Claude gets it in the appended system prompt (CA:2889-2910); Codex gets each section as an `additionalContext` entry (`apps/server/src/provider/CodexDeveloperInstructions.ts:42-61`); ACP and prompt-borne providers get it wrapped around the first prompt (OI:88-162).
Top-level threads, `t3_thread_launch` threads and `delegate_task` children all get the same block; the only per-kind variation is `nativeSubagents` (Codex with ChatGPT sharing) and tool availability (browser, device).
Claude native subagents get only browser and device text through `SubagentStart` (CA:2703-2712, CA:2911-2930).

OI:6-18 (section 1, delegation):

> ## T3 Code orchestration
>
> Ordinary coding tasks need no T3 tools.
>
> - Subagents: use your native tool when the child uses your provider, a model it offers and no settings beyond yours (Claude `Agent`, `run_in_background:false`; Codex `spawn_agent`, then wait). Use `delegate_task` for another provider's model, user-asked settings, a separate checkout (`isolation:"worktree"`), or `delegate_task` by name. A native type on another provider's model counts too. Background agent: `delegate_task`, never a background `Agent`. Workflow only when asked.
> - Call `orchestrator_capabilities` once per thread, before the first `delegate_task`. Again only after an error or a user-named provider change. Settings go in `target.options`. Provider or model unavailable: say so. Never switch unasked or fall back to native tools, Workflow or CLIs. Never make a child's checkout in the shell or in `task`.
> - Every new delegate review or re-check is a new `delegate_task` (brief, findings, objections), never a `t3_thread_send`. Fix small review findings yourself; start no delegate for them. When told to proceed without a delegate, or to run fewer, `task_cancel` the extras. Start no replacement.
> - Follow a running delegate's `next`. Don't poll it (`task_status`, `sleep`, watchers, Monitor, ScheduleWakeup). Stop a delegate run you replace or no longer need with `task_cancel`, never `t3_thread_interrupt` on a `childThreadId`.
> - As a subagent or child, do the work yourself. Start no subagents unless your task says to.

OI:13 (variant without native subagents): "Use `delegate_task` for subagents, including when the child uses your provider and model. Set `isolation:"worktree"` for a separate checkout."

OI:19-26 (section 2, threads, settle, schedule):

> - `t3_thread_launch` and `create_threads` make new top-level threads, only when the user asks for a new thread. "Subagent", "delegate", and "parallel" never mean one. Worktree thread: set `workspaceStrategy`. Honor a requested base. Otherwise independent work uses the default branch as `remote/branch` with `startFromOrigin:true`; with no remote, use the local default. Required unpublished commits and dependent work use their local base. Shell worktrees don't bind it, and no checkout setup in its prompt. No `workspaceStrategy`: project root, not your worktree.
> - Given a thread id, `t3_thread_read` it before you answer about it. Asked to settle a thread, this one too: `t3_thread_organize`.
> - Another machine: `t3_environment_links` lists linked ones. Pass its `environmentId` and that machine's `threadId` to T3 tools. Continuing this thread there: `t3_thread_handoff`, not a delegate.
> - Unlinked ("delegate this to my vps"): `t3_environment_link` with a `hint` from the user's words, never a pairing code in chat.
> - In your reply, mention a thread by its `link`, verbatim, never a plain title or bare id.
> - A login, token, PIN, pairing code or sudo password only the user can give: call `request_secret`, not a chat ask or a handoff. Not for access you have. Sudo: ... Asked only to schedule: `schedule_task` without running its prompt.
> - Adding or changing an MCP server for T3 Code's agents: `t3_mcp_server_update`, never settings.json.
> - T3 tools may load late. Try the name once before you call it absent.

OI:27-30 (section 3, visuals):

> - Answer data with a trend or comparison with a chart and show any visual the user asks for here: pass an HTML file path or inline HTML to `html_preview`, then `html_render`. A screenshot on disk or a text description doesn't show it. Never start a server for it. Page tools write only on user request. Never use them to show results. Asked for an image to post, send or use elsewhere: a `.png` file and its path, never `html_render`.
> - Never use `preview_*` unasked to verify or show your own edit. Use them when the current request asks for browser work, including recording edits, or names a page or tab. ...

Claude-only, CA:2684-2698:

> ### Background work you wait on
> To wait for a background command or Monitor, call `t3_background_wait` with `taskIds: ["<id>"]` before ending your turn. If only the user can end it (a sign-in), add `needsUserAction: true`. Do not mark work you leave running, or PRs.

> ### Text the user must read mid-turn
> Text you write before a tool call may reach the user only as a one-line summary. ... send it with `send_to_user`.

CA:2700 appends to the browser block (nightly-only, `f3cf2824dc` 2026-12-08): "A browser tool that project docs name but that is not installed is no reason to switch: use preview, and do not install it."

Tool descriptions that carry the same steer: `task_status` "Do not call it on a running task before its completion wakes you" (OT:110); `t3_thread_wait` "On timeout, with `next` end your turn; without, call again" (OT:307); `t3_thread_interrupt` "For a delegate, use `task_cancel`" (OT:321); `create_threads` "Not delegation" (OT:234); running-task `next` text "Completion wakes this thread. Do not wait on it or poll it." (C:236-237).

Nightly vs stable: the only change to OI's orchestration text is the removal of "No link tools: say to enable Settings → Labs → Linked environments." (`7eb91c3ad8` 2026-12-10).
Everything else quoted above is already in v0.1.15, except the Claude browser suffix and `needsUserAction`.

### 6.2 Contradictions with bstack

1. **Who is a subagent.**
   T3-NATIVE.md:61: "A subagent is a `delegate_task` child."
   OI:12: "use your native tool when the child uses your provider, a model it offers and no settings beyond yours ... Use `delegate_task` for another provider's model, user-asked settings, a separate checkout ..., or `delegate_task` by name."
   Soft conflict: bstack names `delegate_task` by name and always sets `target.options` (effort, speed), which T3's rule counts as a reason for `delegate_task`. A role on `inherit-parent` with no options is the case T3 would send to native `Agent`.
2. **Worktree writers.**
   T3-NATIVE.md:67 and poteto-mode SKILL.md:100: "A writer that needs its own tree is a `t3_thread_launch` thread with `workspaceStrategy` ..."
   OI:19: "`t3_thread_launch` and `create_threads` make new top-level threads, only when the user asks for a new thread. 'Subagent', 'delegate', and 'parallel' never mean one."
   OI:12: "Use `delegate_task` for ... a separate checkout (`isolation:"worktree"`)."
   Hard conflict. Also hit by arena SKILL.md:24, no-prose SKILL.md:36, swarm SKILL.md:31, interrogate SKILL.md:19, figure-it-out SKILL.md:33, visual-parity.md:7, autopilot-full.md:23, poteto-help SKILL.md:144, and T3-NATIVE.md:93, :100, :101.
3. **Base for a new worktree.**
   T3-NATIVE.md:67: `"baseRef":"<commit or branch>", ... "startFromOrigin":false`.
   OI:19: "Otherwise independent work uses the default branch as `remote/branch` with `startFromOrigin:true` ... Required unpublished commits and dependent work use their local base."
   Conflict for independent work only; arena/no-prose replicates on a local commit are the "required unpublished commits" case and agree.
4. **Checkout made by the child.**
   poteto-mode SKILL.md:89 and T3-NATIVE.md:63: "A read-only child that must run code at another commit adds a detached worktree for it (`git worktree add --detach <dir> <sha>`)."
   OI:15: "Never make a child's checkout in the shell or in `task`."
   interrogate SKILL.md:19 copies uncommitted changes into a new worktree by hand, which is the same pattern.
   Conflict in wording: the brief tells the child to make a checkout in the shell. The detached case has no T3 equivalent (`isolation:"worktree"` bases on the parent `HEAD` only), so bstack may keep it on purpose but should say why.
5. **Mid-turn `task_status`.**
   T3-NATIVE.md:65 / poteto-mode SKILL.md:89 / swarm SKILL.md:35: "Use `task_status` only when the result is needed mid-turn."
   OT:110: "Do not call it on a running task before its completion wakes you." OI:17: "Don't poll it (`task_status`, ...)."
   Conflict for a running task; reading a finished result also consumes its wake (OT:110, "Reading it marks it delivered").
6. **Waiting on a launched thread.**
   T3-NATIVE.md:66 "wait with `t3_thread_wait`", arena SKILL.md:24 "Wait on it with `t3_thread_wait`", swarm SKILL.md:35.
   OT:307 caps a wait at 45 s and returns no `next` for a non-delegated thread (OMS:4092-4122), and OI:17 bans polling.
   Conflict in practice: waiting for a long launched worker is a chain of 45 s calls inside one turn, which is the polling T3 tells agents not to do [inferred].
7. **Pause a schedule.**
   T3-NATIVE.md:37, autopilot-full.md:90, pause-safely.md:5: `update_scheduled_task` (`enabled: false`).
   OT:180, OT:207: "`scheduledTaskId` updates only given fields; `enabled=false` pauses." / "To pause instead, use `schedule_task` with `enabled=false`."
   Hard break: the tool no longer exists.
8. **Pending questions.**
   T3-NATIVE.md:109: "`t3_pending_request_list`, `t3_pending_request_read`, `t3_pending_request_respond`."
   TT:149: one `t3_pending_request` tool with `action`.
   Hard break.
9. **Reading a transcript from the start.**
   T3-NATIVE.md:107, show-me-your-work SKILL.md:59, no-prose SKILL.md:40: "follow `nextPosition` until `hasMore` is false".
   OT:262: "Newest first; ... from the start: `afterPosition=-1`, then `nextPosition`."
   Break: without `afterPosition: -1` the loop stops after the newest page [inferred from OMS:3892, 4008-4010].
10. **Launch retries.** Not a contradiction, a gap: T3 now takes `clientRequestId` on `t3_thread_launch` ("On error or lost reply, reuse `clientRequestId`", PT:140); bstack's launch recipes omit it, so a retried launch can make a second thread.
11. **Settling threads.** The operator's global CLAUDE.md settles child threads with `t3_thread_organize`; OI:20 agrees; no bstack skill mentions it. Gap, not conflict.
12. **`html_render`.** T3-NATIVE.md:120 "`html_preview` then `html_render` to show a built page in the thread" agrees with OI:29; OI:29 adds that a chart is the default answer for trend or comparison data. No conflict.
13. **Review rounds.** T3-NATIVE.md:99 "A fresh `delegate_task` round. `t3_thread_send` only to a `t3_thread_launch` thread that holds needed state." agrees with OI:16. No conflict.

## Needs a probe

- Native Claude `Agent` subagent: does a foreground `Agent` see `mcp__t3-code__*` tools, and which thread do its calls act as? Observation: the `threadId` in a `t3_worktree_status` call from inside the subagent.
- Codex `spawn_agent` child: does it see T3 tools? Observation: whether `orchestrator_capabilities` resolves inside the spawned agent.
- `delegate_task` `isolation:"worktree"`: the child's branch name at its first git command versus `thread.branch` after the LLM rename; and that the worktree persists after `task_cancel` (observation: `git worktree list` before and after).
- `t3_thread_launch` thread completion: confirm no wake reaches the launcher. Observation: launch a short thread, end the turn, and see whether the launcher thread starts a new run when it finishes.
- `t3_thread_read` with no `afterPosition` on a thread longer than one page: confirm `hasMore` is false on the first (newest) page.
