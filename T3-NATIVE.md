# T3-native contract

pstack upstream (`cursor/plugins`, path `pstack/`) is written for Cursor.
This repo ships the same skills adapted to T3 Code, for Claude Code and Codex threads alike.
This file is the translation contract.
Every skill follows it, and every upstream sync applies it to the incoming change.
When upstream text and this contract disagree, this contract wins.

Keep upstream wording wherever it is harness-neutral.
Change only what names a Cursor mechanism, and replace it with the T3 mechanism below, not with vague "whatever the harness offers" prose.
`node scripts/check-t3-native.mjs` enforces the mechanical part.

## What reaches an agent

`npx skills add bryceeppler/bstack -g -a claude-code -a codex` copies each `skills/<name>/` directory into `~/.agents/skills/<name>/` (Codex reads it there) and symlinks `~/.claude/skills/<name>` to it (Claude Code reads it there).
Nothing else in this repo reaches an agent: not this file, not `README.md`, not `scripts/`, not `t3/`.
A skill links only inside its own directory or to a sibling skill (`../<other-skill>/...`).
Anything a skill needs at runtime lives under its own `references/`, `playbooks/` or `scripts/`.

## Drift

`t3/snapshot/` records what the installed T3 build offers agents.
`tools.json` lists every T3 tool with the providers that see it, its parameters and enum values, and the result fields of a few read-only tools.
`guidance.claude.md` and `guidance.codex.md` hold the text T3 injects into a fresh Claude thread and a fresh Codex thread.
`scripts/t3-snapshot.mjs` captures all three from the transcripts of two fresh threads.
Parameters come from the schemas the Claude thread is offered; both providers talk to the same T3 tool server, and the Codex capture records only which tools Codex sees.
`t3/probes/results.json` records the runtime facts below, observed by `scripts/t3-probe.mjs` in throwaway threads on both providers.
Each fact names its probe in brackets.
`t3/INVENTORY.md` maps every T3 tool, parameter and behavior bstack names to its status, with the source line or probe behind it.

After a T3 update, run `scripts/t3-drift.sh`.
It re-captures the snapshot, reruns the probes and runs the checker.
`git diff t3/` is then the list of what T3 changed, and the checker names every skill line the change breaks.

## Harness facts

Rows marked † were re-probed on 2026-12-31 [skill-loading, skill-invocation].
The rest date from the 2026-10-10 probe.

| Fact | Claude Code | Codex |
|---|---|---|
| User skills | `~/.claude/skills/` | `~/.agents/skills/` and `~/.codex/skills/` † |
| Project skills | `<cwd>/.claude/skills/` | `.agents/skills/` in every directory from the project root to the cwd |
| Reads the other's folder | No | No |
| Follows a symlinked skill directory | Yes | Yes (user and repo scope) |
| Where a loaded skill's location shows † | `Base directory for this skill: <dir>` at the top of the loaded skill | `<path><dir>/SKILL.md</path>` with a skill the user runs, symlinks resolved, and `(file: rN/<name>/SKILL.md)` in the skills list, whose header defines each `rN` root |
| `disable-model-invocation: true` † | Hidden from the model, and its skill tool cannot load it. A `delegate_task` brief that opens with `/<name>` does load it, which it did not on 2026-10-10. | Ignored. Codex reads `agents/openai.yaml` instead |
| `agents/openai.yaml` `policy.allow_implicit_invocation: false` † | Ignored | Hidden from the skills list. `$<name>` still loads it, path included. A `delegate_task` brief that opens with `/<name>` loads nothing |
| How the user runs a skill | `/<name>` | `$<name>` |
| The same skill name installed globally and in the project | Not probed | `$<name>` loads neither copy, so install globally or per project, never both |
| New project skills | Seen by a new session | Cached per workspace at the first scan in a running Codex: skills added later show up in a fresh workspace or after a restart |
| `paths:` frontmatter | The skill stays out of the skill list ("Unknown skill") until the agent works on a matching file | Ignored |

## T3 facts

Observed on T3 0.1.19-nightly.20261231.7085 on both providers unless a source line at that tag (commit 5a1954c53d) is cited.
Stable v0.1.18 has every tool and parameter bstack uses.
Two differences are nightly only: a `notifyOnCompletion` wake survives a T3 server restart (`ce75d7a6a5`), where stable drops it, and `pull_request_merge` takes `settleThread` (`3dd4e409113`).

### Children and threads

- A `delegate_task` child is its own thread under its parent, with T3's tools and guidance, and its T3 tool calls act as that thread [native-vs-delegate].
  Its completion wakes the parent, and T3 settles it when it finishes.
  `mode: "wait"` returns after at most 45 seconds and timed out on a trivial child [native-vs-delegate].
- A native subagent (Claude Code's `Agent`, Codex's `spawn_agent`) is not a T3 thread, and its T3 tool calls act as the parent thread [native-vs-delegate].
- `isolation: "shared"`, the default, runs the child in the parent's checkout.
  `isolation: "worktree"` gives it a new checkout off the parent's `HEAD`, on a branch T3 names from the task [writer-isolation, worktree-followup].
  Uncommitted edits stay out, and the checkout stays after the child finishes.
- `t3_thread_send` to a finished child starts a new task in the same thread and checkout, returns its `taskId`, and wakes the parent when it ends [worktree-followup].
- A `t3_thread_launch` thread is top level.
  With `notifyOnCompletion: true` it wakes its launcher once, when its first run and the work that run delegated end [launch-notify].
  A later run in it wakes no one [launch-notify], and `t3_thread_wait` returns after at most 45 seconds, so a launcher waits on a later run with repeated calls.
- A child reads its brief as a message from another agent, not from the user.
  A child refused to merge a PR with a failing check on its parent's word, one Codex writer refused to commit for a brief without the `worker.md` line and did the same work under a brief with it, and Codex children mostly refused to ask the operator a question their parent asked them to [writer-isolation, pending-request].
- `task_status` and `task_cancel` reach only the caller's own tasks (`apps/server/src/mcp/OrchestratorMcpService.ts:2507-2520`).
- A child's question wakes its parent [pending-request].
  `t3_pending_request` with `action` `list`, `read` or `respond` answers a question pending in any thread, and cannot approve a permission request.
- `t3_thread_read` returns the newest page first.
  To read from the start, pass `afterPosition: -1`, then follow `nextPosition` until `hasMore` is false [native-vs-delegate].

### Pull requests

- `pull_request_create` pushes the branch, opens the PR and links it to the calling thread [writer-isolation].
  It opens a ready PR unless it gets `draft: true`.
  Without `base` it targets the branch the checkout came from, which fails with "base invalid" in an `isolation: "worktree"` child whose parent branch is not on the remote [writer-isolation].
- A shell `gh pr create` also links its PR to the thread that ran it (`apps/server/src/orchestration-v2/PullRequestSyncReactor.ts:288-325`).
  `gh stack submit` links nothing, and after `link_pull_requests` T3 lists the layers as one native stack, bottom to top, once it has read them from GitHub [gh-stack].
- `pull_request_create` with a `base` that is the branch of an open PR puts the new PR on that PR's native stack, and `stack: false` keeps it out [gh-stack].
- PR tools in a child act on the child's thread, and nothing links the child's PR to the parent [writer-isolation].
- A child cannot watch a PR, because `watch_pull_request` is not in its tool list [writer-isolation].
  A parent can watch its child's PR, which also links the PR to the parent.
- `pull_request_merge` needs `expectedHeadSha`, refuses a moved head or a draft, and makes a merge commit unless `method` says otherwise [writer-isolation].
  On a layer of a GitHub stack it fails with `stack: false`.
  `stack: true` lands that layer and every open layer below it, and retargets the next one up to trunk.
  It refuses while a layer below is a draft [gh-stack].
  A merge can settle the thread when its turn ends, where the operator's settle-on-merge setting is on, unless it passes `settleThread: false`.
- `ci_logs` returns the tail of a PR's failing GitHub Actions job [writer-isolation].
- A watch wakes the thread when a check fails, when the required checks pass, once every check finishes after a failure, when a workflow waits for approval, on another login's comment or review, when the branch conflicts (a conflict from before the watch included), when the merge queue drops the PR, when no check reports within 15 minutes of a push or, with `until: "merged"`, of the watch, and once when the PR merges or closes (`apps/server/src/orchestration-v2/pullRequestWatch.ts:235-547`, `:792-817`).
  A merge or close by this thread's own `gh pr merge`, `gh pr close` or `gh stack merge` ends the watch without a wake.
  A watch never wakes on a comment from the thread's own GitHub login, a check sitting in the queue, or a branch falling behind on GitHub.
  It ends when the PR merges or closes, on `unwatch_pull_request`, when its thread settles, or after 10 comment-only wakes in a row.
  `until: "merged"` keeps the thread Working until the merge.

### Schedules

- `schedule_task` with a `scheduledTaskId` updates only the fields it gets, and `enabled: false` pauses the task [schedules].
- Its description now says to schedule only when asked and to wait in the session otherwise.
  A skill that names a schedule is that ask: 41 of the 43 bstack threads that watched a PR after the change reached this machine still armed the babysit-pr backstop.
- Only the call that creates a webhook task returns its `webhookUrl` (`packages/contracts/src/orchestratorMcp.ts:1134-1137`).

## Skills, paths and briefs

- **A skill named in bold or in backticks, or run as `/<name>`, in agent-facing text** (`the **how** skill`, `**unslop**`, "Use `why` step 2", "Run `/deslop`") is the file `../<name>/SKILL.md`, resolved from the naming skill's base directory.
  A principle named without its prefix (`the **prove-it-works** principle skill`) is `../principle-<name>/SKILL.md`.
  Keep upstream's short form in the text.
  Read the file.
  Do not expect the harness's skill tool to load it, because almost every pstack skill is user-only.
- **Standalone skills.** Any skill can run without poteto-mode, so a skill that names another skill carries this sentence right after its title: "A skill named in bold or in backticks, or run as `/<name>`, is the file `../<name>/SKILL.md` beside this skill's directory, and a principle named without its prefix is `../principle-<name>/SKILL.md`. Read the file and follow it. Most pstack skills are user-only, so your skill tool cannot load them."
  A skill that delegates adds "Every `delegate_task` call follows the defaults in the Subagents section of `../poteto-mode/SKILL.md`."
  The checker enforces both.
  Principles and poteto-mode are exempt.
- **Base directory.** Take it from the harness (see Harness facts).
  If the harness gave none, the global install puts skills in `~/.claude/skills/<name>/` on Claude Code and `~/.agents/skills/<name>/` on Codex.
- **Scripts** run from the skill's base directory (`<babysit-pr dir>/scripts/pr-wait`).
  Upstream's repo-relative `pstack/skills/...` paths become base-directory paths.
- **A brief that needs a child to follow a pstack skill** gives the absolute path of that `SKILL.md` and says to read it in full before any work.
  Never start a brief with `/<name>` or `$<name>`, because a Codex child loads nothing from `/<name>`.
  Give script paths as absolute paths too, since a child that never loaded the skill has no base directory.
- **Skill text that tells the user to run a skill** keeps upstream's `/<name>`.
  The README says once that Codex threads type `$<name>`.
- **User-only skills.** Keep `disable-model-invocation: true` in `SKILL.md` exactly where upstream has it.
  Each such skill also ships `agents/openai.yaml` with `policy.allow_implicit_invocation: false`, so Codex hides it the same way.
  The checker fails when the two disagree.
- **`paths:` skills.** Keep `paths:` as upstream wrote it, but a `paths` skill drops `disable-model-invocation`, so the model can load it when it touches a matching file (`typescript-best-practices`).
- **Frontmatter.** `name` equals the directory name.
  Drop Cursor UI fields (`mode`, `icon`, `color`, `reminder`).

## Skill locations

A skill that creates or finds skills covers both harnesses, because a T3 project can run Claude Code and Codex threads side by side.

- **Create** the real directory at `.agents/skills/<name>/`, then the relative symlink `.claude/skills/<name> -> ../../.agents/skills/<name>`.
  Commit both.
- **Find** in `.agents/skills/`, `.claude/skills/`, `~/.agents/skills/` and `~/.claude/skills/`.
  Entries that resolve to the same real path are one skill.
- Any line that names `.agents/skills` also names `.claude/skills`, and the reverse.

## Delegation

A subagent is a `delegate_task` child.
These defaults replace upstream's `Task` defaults.
T3's guidance sends a same-provider child with no settings of its own to the native subagent tool, and a child named as `delegate_task` or given its own settings to `delegate_task`.
bstack's children are both, so they stay `delegate_task` children.

- **Spawn.** `delegate_task` with `mode: "async"`, a `title` that names the role and the slice, a `clientRequestId` that is stable across retries of one round and distinct per round, and `target` set from the role (see Model roles).
  Keep `runtimeMode` inherited.
  A read-only child gets "read-only: inspect only, no writes, no git commands" in its brief, not a weaker mode, so its MCP tools stay available.
  A read-only child that must run code at another commit adds a detached worktree for it (`git worktree add --detach <dir> <sha>`) and removes it after, and never exports `GIT_DIR` or `GIT_WORK_TREE` around a run, because a test's `git init` under them rewrites the real repository's config.
- **Briefs stand alone.** The child gets only the brief: the goal, absolute file pointers rather than inlined context, constraints, the report format, and whether it may delegate further ("Do not delegate" otherwise).
- **Wait.** A child's completion wakes the parent.
  End the turn instead of polling.
- **Fresh by default.** A fix round, follow-up, retry or next queue item is a new `delegate_task` with consolidated scope: the original brief, every later directive, the prior report and branch.
  A child that holds state that is costly to move, such as its own checkout, uncommitted changes or a running dev server, gets its follow-ups in its own thread with `t3_thread_send`.
- **Own checkout.** Parallel children with the default `isolation: "shared"` work in the parent's checkout, so they own disjoint files and run no git commands.
  A writer that needs its own checkout and branch is a child with `isolation: "worktree"`.
  Commit first, because uncommitted edits do not reach its checkout.
  One writer per checkout or branch.
  A child that opens a PR passes `base` to `pull_request_create` and reports the URL, and the parent links it.
- **Another base.** A writer that must start from a branch or commit other than your `HEAD` is a `t3_thread_launch` thread with `workspaceStrategy: {"type":"worktree","baseRef":"<branch or commit>","branch":"<new branch>"}`, a `clientRequestId`, `notifyOnCompletion: true`, the brief in `message`, and the role's model as `modelSelection: {"instanceId": "<providerInstanceId>", "model": "<model>", "options": {...}}` (note `instanceId`, not `providerInstanceId`).
  Its end wakes you, so end the turn, then read it with `t3_thread_read`.
  Wait with `t3_thread_wait` only on a later run in it.
- **Irreversible steps.** Merges, force-pushes and deploys stay in the thread the operator started, because a child reads its brief as another agent's request and may refuse.

## Model roles

`/setup-pstack` writes `~/.config/pstack/pstack-models.md`.
Skills name that exact path whenever they mention the file.
Nothing loads it up front.
A skill reads it when it delegates.
A `## project <owner>/<repo>` section applies only in a checkout whose `origin` is that GitHub repository, and there its lines replace the same roles' lines above it; `/setup-pstack` keeps such sections unchanged.

```
# budget: large (xhigh)
feature, refactoring: <providerInstanceId>/<model> (<effort>)
interrogate reviewers: <entry>, <entry>, <entry>
```

- An entry is `<providerInstanceId>/<model>` with an optional `(<effort>)`, validated against `orchestrator_capabilities`.
  A model with no effort option takes no `(<effort>)`.
  `inherit-parent` (or `auto`) runs the role on the parent thread's model: omit `target`.
- Pass an entry as `target: {"providerInstanceId": ..., "model": ..., "options": {"<effort option id>": "<effort>"}}`.
  The effort option id is the one `orchestrator_capabilities` lists for that model (`effort` on Claude, `reasoningEffort` on Codex).
- `swarm workers` may list fallback entries after its first.
  Swarm and the Shipping verifier try them in order only when the entry before cannot start or cannot drive the lane's surface, and log each fallback.
- The effort ladder is `xhigh` > `high` > `medium` > `low`, and no role runs above `xhigh`.
  Options outside it (`max`, `ultra`, `ultracode`, `ultrathink`) are never chosen by a budget.
- A role with no line keeps the skill's default.
  With no file at all, single roles run `inherit-parent`, and a panel role takes the parent model plus the strongest model of each other provider that `orchestrator_capabilities` reports with `canRunChildTask`, up to three entries.
  Say so in the reply and suggest `/setup-pstack`.
- Role names stay exactly as upstream: `feature, refactoring`, `bug-fix`, `perf-issue`, `hillclimb`, `judgment and prose`, `arena runners`, `arena cross-judge pool`, `swarm workers`, `interrogate reviewers`.
  A role upstream retires is retired here too.
  bstack adds `owner small`, `owner standard` and `owner deep`, which Autopilot-full reads for each owner's model.

## Translation table

| Cursor / upstream | T3 |
|---|---|
| `Task` tool, "spawn a subagent", `subagent_type`, `run_in_background: true` | `delegate_task` per Delegation. |
| `subagent_type: "poteto-agent"`, `agents/poteto-agent.md` | The brief opens with the text of `poteto-mode/references/poteto-agent.md`, its `<poteto-mode SKILL.md>` placeholder replaced by the absolute path. Routed skills (`how`, `why`, `interrogate`, `reflect`, `swarm`) keep the briefs they prescribe. |
| `skills/poteto-mode/worker.md`, "kickoff", a Project worker | The file keeps its place and upstream's word "kickoff", which is the child's brief. A Project worker is a `delegate_task` child with `isolation: "worktree"`. Its PR lines follow Delivery, not upstream. |
| `agents/comment-sicko.md` | `no-comments/references/comment-sicko.md`, pasted verbatim at the top of the child's brief. |
| `readonly: true`, "readonly strips MCP" | "read-only" in the brief. Mode stays inherited. |
| Model slugs (`grok-*`, `claude-*-xhigh`, `gpt-*`), "default model X" | The role name ("your `bug-fix` model"), resolved per Model roles. |
| A rule about one named model (Opus always runs fast, the Fable exception, a Gemini effort cap), a `# defaults: N` line and its migration of old default slugs | Dropped. Roles and `orchestrator_capabilities` decide the model, and speed follows poteto-mode's rule: standard speed passed explicitly, fast mode only when CI or trunk is red or a person is blocked. |
| `/setup-pstack` rule, `~/.cursor/rules/pstack-models.mdc`, `alwaysApply` | `~/.config/pstack/pstack-models.md`, read on demand. |
| Resume, message or queue a follow-up on a subagent | A fresh `delegate_task` round. `t3_thread_send` only to a child that holds needed state, such as its own checkout. |
| Cloud agent, `environment: "cloud"`, cloud VM, background agent | A `delegate_task` child, with `isolation: "worktree"` when it needs its own checkout. Everything runs on this machine. |
| "each worker gets its own worktree" | `delegate_task` with `isolation: "worktree"`, or a `t3_thread_launch` thread for another base, per Delegation. |
| `/loop`, polling loops, wake-ups | The **babysit-pr** skill for PR events (`watch_pull_request` plus its one backstop), `schedule_task` for a time cadence (`{"type":"interval","everyMs":...}` or `{"type":"fixed_time","timeOfDay":"09:00","weekdays":[1,2,3,4,5]}`), `run_scheduled_task_now` for an immediate tick. Child completions arrive as notifications. Arm it and end the turn. |
| `scripts/watch-pr/watch-pr`, its queued-stack verdicts, and Shipping's 5-minute fallback check | Deleted. The **babysit-pr** skill waits and judges: `watch_pull_request` waits, its `pr-wait --check` gives each PR's verdict, and its one 30-minute backstop covers what the watch cannot see. Drop upstream changes to `watch-pr`, and map any upstream wait or verdict text to that skill. |
| `gt` (Graphite) stack bookkeeping | `gh stack` per the `gh-stack` skill. `list_thread_pull_requests` (any `threadId`) for a thread's PRs, `pull_request_read` for a head SHA and state. |
| A run's built-in PR tool, `draft: false` | `pull_request_create` with `draft: true` and `base`, which pushes the branch and links the PR to the calling thread, then `pull_request_update` with `ready: true` when Delivery says. A child's PR links to the child's thread, so the child reports the URL and the parent links it with `link_pull_request`. `link_pull_requests` links a stack's layers. `unwatch_pull_request` before handing a PR back to the user. |
| Origin forge (`origin pr ...`, `command -v origin`) | T3's PR tools: `pull_request_create`, `pull_request_read`, `pull_request_update`, `pull_request_merge`, `pull_request_respond`, `ci_logs`, `ci_rerun`. `gh` only for `gh stack` and inside scripts, which cannot call T3's tools. |
| `agent-transcripts/*.jsonl`, `~/.cursor/projects/...` | `t3_thread_search` to find threads (a bounded hint, not an index), `t3_thread_list` (with `includeSubagents`, paged by `cursor`) to enumerate, `t3_thread_read` for a timeline: `view: "activity"` includes tool calls, and from the start it takes `afterPosition: -1`, then each `nextPosition` until `hasMore` is false. Recover a truncated item with `itemId` plus `textOffset`. `t3_thread_list` has no worktree field; `t3_thread_read` returns `thread.worktreePath`. |
| Cursor restart, "local agents are dead" | Threads, delegated tasks, schedules and PR watches persist across T3 restarts. Reattach with `t3_thread_list`, `task_status` and `list_thread_pull_requests`. |
| `AskQuestion` | Ask plainly in the thread. A child's question wakes its parent. Answer a question pending in any thread with `t3_pending_request` (`action` `list`, `read` or `respond`). |
| Cursor's todo list ("open a todolist") | The harness's task list (Claude Code's task tools, Codex's plan tool). Without one, a checklist file at `~/.local/state/pstack/checklists/<repo>-<branch>.md`. |
| `control-ui`, `control-cli` (`cursor-team-kit`) | The project's own verification skill if it has one (see `create-verification-skill`). Otherwise the `playwright-cli` skill for web UIs, or `preview_*` when the user needs to see or touch the browser (`preview_recording_start` / `preview_recording_stop` for video), `device_*` for iOS and Android simulators, and the shell for CLIs and TUIs. |
| `deslop` from `cursor-team-kit` | The bundled `deslop` skill (`skills/deslop/`). |
| `create-skill` (Cursor built-in) | The `skill-creator` skill when installed, otherwise the Authoring-a-skill playbook. |
| Cursor's built-in `babysit` skill | Drop the reference. The Babysit playbook stands alone. |
| Cursor hooks, `.cursor/` rules, Cursor settings | `AGENTS.md` / `CLAUDE.md` (project or user), project skills per Skill locations, `~/.config/pstack/pstack-models.md`. |
| Cursor custom modes ("press option+enter", mode toggles), `mode: true`, `reminder:` | Skills run by name (`/poteto-mode`, `$poteto-mode` on Codex). No toggles. |
| `git show origin/main:pstack/skills/<path>` (re-read a skill from trunk) | Read `<skills dir>/<path>` from the installed copy (`<poteto-mode dir>/../<path>`). `npx skills update -g` refreshes it. |
| Secrets typed into chat | `request_secret`, then pass the `secretRef` to the tool that needs it. |
| A webhook-triggered automation, a Cursor routine, a secret-request card | `schedule_task` with `{"type":"webhook"}`; the run sees the request only through `{{body.path}}` placeholders in the task prompt. Report the `webhookUrl` the creating call returns (T3 Connect remote access when it is missing). A signing secret comes from `request_secret` and goes to `signature.secretRef`. |
| Screenshots or video for the human | `preview_*` and `device_*` captures. `html_preview` then `html_render` to show a built page in the thread. |
| Bugbot | Keep the name. It is a GitHub review bot, and the same triage applies to any review bot on the PR. |
| "Never require Graphite (`gt`)" | "Never require `gt`." |
| Transcript scope (`~/.cursor/projects/<workspace>/`) | `t3_thread_list` and `t3_thread_search` default to the calling thread's project. Pass another `projectId` only when the user asks: other projects hold unrelated private chats. |

## Delivery

bstack's PR rules differ from upstream on purpose.
Each new head of a ready PR restarts CI on billed hosted runners, so bstack spends as few ready heads as it can.
An upstream sync keeps these rules and drops incoming text that contradicts them.

| Upstream | bstack |
|---|---|
| Prefer five narrow PRs to one large PR | One PR per shippable change. Stack only when each layer needs its own review before the next can proceed. A PR into an integration branch with its own open PR passes `stack: false`. |
| Open every PR ready, never as a draft (Opening a PR, `worker.md`) | Open a PR with `pull_request_create` and `draft: true`, and mark it ready once with `pull_request_update` and `ready: true`, when its final head has passed its checks, its gate and its proof pass. A stack layer above the bottom and an unfinished integration branch stay drafts. |
| A hand-built base-branch stack (`gh pr create --base`, `gh pr edit --base`, retarget after a merge) | `gh stack` per the `gh-stack` skill, with its layers linked by `link_pull_requests`, and a layer lands with `gh stack merge <pr> --yes`. That skill is not in this repo. It installs beside these skills with the `github/gh-stack` extension. |
| A lone PR gets an independent verdict only when Shipping lands it | Every PR that changes product code gets one independent proof pass on its final head before it is marked ready, and its verdict goes in the PR body (Opening a PR, `references/proof-pass.md`). No second full pass by default. |
| Autopilot-full gives each owner a PR to merge | One run branch per run. Owners open no PRs, the root lands each verified issue on the run branch, and the run opens one PR that merges with `pull_request_merge` and `method: "merge"`. |

## Relied-on guidance

T3 injects its guidance into every thread and child on both providers.
Where that guidance already states a bstack rule, skills leave the rule out.
`RELIED_ON_GUIDANCE` in `scripts/check-t3-native.mjs` lists those lines, and the checker fails when a re-captured snapshot loses one, so the rule goes back into the skills that relied on it.

## Scripts

- `worktree-audit.sh`: `--activity <tsv>` supplies the last T3 activity per worktree, built from `t3_thread_list` plus `t3_thread_read` (`worktreePath`, latest run).
  T3 worktrees live in `~/.t3/worktrees/<project>/`.
- `package.json`, `bun.lock`: gone.
  Upstream's only tests there cover `watch-pr`, which this repo deletes.
- `babysit-pr/scripts/pr-wait`: Theo Browne's tstack watcher, plus a one-shot `--check` verdict, review bots that gate only when named with `--bot`, a green verdict for a head with no CI, and no green verdict for a check that passed only on a rerun of its head (`scripts/pr-wait.test.mjs`).
- `scripts/t3-snapshot.mjs`, `scripts/t3-probe.mjs` and `scripts/t3-drift.sh` keep `t3/` current (see Drift).
  The probes run in `bryceeppler/t3-probe-sandbox`, a private repository with one trivial CI check, cloned at `~/git/t3-probe-sandbox` and added to T3 as a project, and the script refuses any other repository.
  `scripts/t3-probe.mjs --only poteto-mode-task` runs one small real poteto-mode task per provider; it takes most of an hour, so the drift script skips it.
- `scripts/t3-transcripts.mjs` counts T3 tool calls, failures and retries in Claude Code and Codex transcripts, for one thread or for every bstack run since a date.

`skills/statechart/scripts` matches upstream byte for byte, so its tests are upstream's to keep green.

## Writing rules

- Thin over complete.
  Keep the shortest text that still changes behavior.
- Leave out a rule T3's guidance already gives every thread (see Relied-on guidance).
- pstack's voice: terse, declarative, no filler.
  No long-dash character in text you write.
  Verbatim upstream sentences keep theirs.
- Use T3 tool names exactly as T3 exposes them.
- Never mention a Cursor tool, even as a fallback.

## Definition of done

`node scripts/check-t3-native.mjs` exits 0 (pass skill names to check a subset), and `node --test scripts/` passes.
The checker fails on:
- a Cursor mechanism in skill text
- a backticked T3 tool name that is not in `t3/snapshot/tools.json`, a parameter on the same line that is nowhere in the snapshot, or a one-provider tool on a line that does not name its provider
- a `RELIED_ON_GUIDANCE` line missing from either guidance snapshot
- a line that pages `t3_thread_read` by `nextPosition` without starting from `afterPosition`
- a bold skill name that resolves to no directory, and a broken or escaping relative link
- a frontmatter `name` that differs from its directory
- a `disable-model-invocation` skill without the matching `agents/openai.yaml`, or the reverse, and a `paths` skill that is also user-only
- a models-file mention without its full path
- a skill-location line that names only one harness's folder
