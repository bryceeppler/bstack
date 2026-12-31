# pstack for T3 Code

pstack is an engineering skill library for coding agents. Lauren Tan ([poteto](https://x.com/poteto)) wrote it for Cursor: one mode skill that routes every task to a playbook, principles that ground each decision, and verification strict enough to parallelize with confidence. This repo ships it to [T3 Code](https://github.com/pingdotgg/t3code) as 62 skills that work in Claude Code and Codex threads alike, with every delegation running as a T3 child on the model you picked for that role.

## Install

```bash
npx skills add bryceeppler/bstack -g -a claude-code -a codex
```

This puts one copy of each skill in `~/.agents/skills/` (Codex reads it there) and a symlink in `~/.claude/skills/` (Claude Code reads it there). Update with `npx skills update -g`. Drop `-g` to install into a single project instead, but install one way or the other, not both: when a skill name exists in both `~/.agents/skills` and a project's `.agents/skills`, Codex resolves neither on `$<name>`.

You also need `gh` with the `github/gh-stack` extension, for stacks and for `babysit-pr`'s `pr-wait`, and Python 3 for `pr-wait`.

## Get started

1. Run `/setup-pstack`. It reads the providers and models T3 offers (`orchestrator_capabilities`), asks for a reasoning budget, and writes `~/.config/pstack/pstack-models.md`: one `role: provider/model (effort)` line per pstack role.
2. Use `/poteto-mode` for anything that needs rigor. It picks one of 22 playbooks and runs the other skills as the steps need them.
3. Stuck, or unsure which skill fits? Ask `/poteto-help`.

Codex threads run every skill as `$<name>` where this README and the skills write `/<name>`.

## How it works on T3

- **Delegation.** A subagent is a `delegate_task` child with the provider, model and effort of its role. Panel roles spawn one child per entry, so `/interrogate` can put Claude and GPT reviewers on the same diff. Children get only their brief, and their completions wake the parent.
- **Models.** bstack ships only defaults: the role names, the model file's format, and each role's built-in default.
  Your choices live in `~/.config/pstack/pstack-models.md`, which `/setup-pstack` writes and which you can keep in a private config repo linked to that path.
  A skill resolves each role in this order: the `## project <owner>/<repo>` section matching the checkout's `origin`, then the file's global line, then the skill's built-in default.
  Each layer wins only for the roles it sets, so a short file overrides a few roles and leaves the rest on their defaults.
- **Worktrees.** A writer that needs its own tree is a `delegate_task` child with `isolation: "worktree"`, one writer per worktree.
- **PRs.** T3's PR tools open, read, update and merge them, `gh stack` builds and lands stacks, and the `babysit-pr` skill does every wait: `watch_pull_request` wakes the thread when checks finish, someone comments, the branch conflicts or the PR merges, one 30-minute backstop catches what the watch cannot see, and `pr-wait --check` turns each wake into a merge verdict.
- **Cadence.** Hourly audits and other recurring work run through `schedule_task`.
- **Both harnesses.** Almost every skill is user-only: `disable-model-invocation` hides it on Claude Code and `agents/openai.yaml` hides it on Codex. Skills reach each other by reading `../<name>/SKILL.md` from their own directory, and a brief hands a child the absolute path of any skill it must follow. Skills that create skills write to `.agents/skills/` and symlink `.claude/skills/`.

[T3-NATIVE.md](./T3-NATIVE.md) is the contract that maps every Cursor mechanism upstream uses to its T3 equivalent, with the harness facts it rests on. `node scripts/check-t3-native.mjs` enforces it, and fails on any T3 tool or parameter that the committed snapshot of T3 in `t3/snapshot/` lacks.

## Skills

`/poteto-mode` runs most of these for you when a step needs them. The table is for when you want one directly.

| Skill | Use it when |
|---|---|
| `/poteto-mode` | Default entry point for any non-trivial task. |
| `/poteto-help` | You're new to pstack, or unsure which skill, playbook, or principle fits. |
| `/babysit-pr` | You want a PR watched through CI and review, and merged when you asked for a merge. Loads on its own whenever a thread waits on a PR. |
| `/setup-pstack` | You want to pick which models pstack uses per role. |
| `/in-your-own-words` | You want the agent to play back your goal and the problem before it starts. |
| `/sharpen` | You want a prompt rewritten deeper, not bigger, before you send it. It returns the prompt, which asks the agent to prototype any choice an experiment can settle, and doesn't do the task. |
| `/reframe` | You can't name what you're building, so you can't ask an agent for it clearly. It lists the problems your description could be, gives the expert terms ranked by how much they'd change what you build, each tied to a checked real project, and rewrites your description with them. |
| `/how` | You want a walkthrough of how a subsystem works. |
| `/why` | You want to know why something was built this way, answered from the commits and PR discussions that made it. |
| `/recall` | You're starting or resuming work and want your recent context rebuilt from your own threads. |
| `/ketchup` | You want what changed in this chat since your last message, in a few plain sentences and small visuals, with just enough context on each action item to make the call. |
| `/ketchup-video` | You want a `/ketchup` catch-up as a short silent video of slides, with the waiting calls as text under it. |
| `/blast-radius` | A small-looking change might break something else, and you want the safety fact proven by running code. |
| `/architect` | You're about to write code that crosses a function boundary and want its shape settled first. |
| `/arena` | You want N parallel attempts at the same thing, then the best parts of each. |
| `/swarm` | You want N parallel workers across slices or races, then one report. |
| `/interrogate` | You have a diff and want different models to try to break it. |
| `/automate-me` | You want your own `-mode` skill, drafted from how you've actually worked. |
| `/make-bot-ui` | You want a page whose buttons wake a T3 thread over a webhook. |
| `/reflect` | A long task landed and you want the recipe captured as a skill edit. |
| `/correct` | You keep correcting agents for the same mistakes and want each fixed at the highest level that works. |
| `/no-prose` | You want to cut agent-facing markdown bloat: enforceable claims become code, types, lints or tests, dead prose goes, and surviving text that fails blinded ablation is dropped. |
| `/teach` | You want to actually understand a change or subsystem. |
| `/tdd` | You're fixing a bug and there's a cheap local test path. |
| `/benchmark-checklist` | You measured a speedup or regression and need to vet the number. |
| `/no-comments` | Strip comments before review. Spawns Comment Sicko. |
| `/deslop` | Remove AI code slop from the branch before you commit. |
| `/typescript-best-practices` | You're reading or editing TypeScript. Loads on its own for `.ts` and `.tsx` files. |
| `/figure-it-out` | No bundled playbook fits. Designs a rigorous playbook for the task. |
| `/show-me-your-work` | You want a reviewable decision trail. |
| `/create-verification-skill` | Your project has no scripted way to prove app behavior. |
| `/maintain-verification-skill` | Your verify skill's feature map has drifted from the app. |
| `/create-formal-verification-skill` | You want a race, invariant, or other property that tests rarely reach formally verified, with a project-local skill to recheck it. |
| `/maintain-formal-verification-skill` | The code a formal verification covers changed, and you want it back in line and each failure called drift or a bug. |
| `/statechart` | You want a TLA+ model or a Lean 4 proof drawn as Mermaid charts, with each rule break or unproven gap marked and the shortest path to each one. |
| `/unslop` | You're cleaning up writing. |
| `/bro` | You want the last message restated in plain language. |
| `/technical-writing` | Docs, RFCs, readmes, PR descriptions, commit messages. |

The 24 `principle-*` skills are indexed inside `poteto-mode` and read by the other skills by name.

## Differences from upstream

- Every Cursor mechanism is swapped for its T3 equivalent per [T3-NATIVE.md](./T3-NATIVE.md). Everything else keeps upstream's wording.
- The model config is a plain file at `~/.config/pstack/pstack-models.md` instead of a Cursor rule.
- Upstream's rules about named models, such as Opus always running fast, are not ported. Roles in the model file decide the model, and a child runs at standard speed unless the job is urgent.
- `watch-pr` is replaced by `babysit-pr`, adapted from Theo Browne's [tstack](https://github.com/t3dotgg/tstack): T3's PR watch does the waiting, `pr-wait --check` gives the verdict, and one backstop covers what the watch cannot see.
- A PR that changes product code gets one independent proof pass on its final head before it is marked ready, and the verdict goes in the PR body.
- `deslop` is bundled from `cursor-team-kit`. The `poteto-agent` and Comment Sicko briefs live in the skills that use them.
- Not ported: the benny Slack automations, the Cursor guide in `docs/`, and the Cursor plugin manifest.

## Staying current with upstream

`UPSTREAM` pins the [cursor/plugins](https://github.com/cursor/plugins) commit this port matches.
`scripts/sync-upstream.sh` three-way merges upstream's `pstack/` from that commit to its head, so git carries every change that touches no translated text and stops on the rest.
Resolve those conflicts through T3-NATIVE.md, run `node scripts/check-t3-native.mjs`, and continue the cherry-pick, which bumps the pin.
`skills/babysit-pr` follows [tstack](https://github.com/t3dotgg/tstack)'s `skills/babysit-pr` instead, reviewed through commit `b4260d8`. [AGENTS.md](./AGENTS.md) holds the rules for agents doing this.

## Credit

Adapted from [cursor/plugins pstack](https://github.com/cursor/plugins/tree/main/pstack) by [Lauren Tan](https://x.com/poteto). The T3 port and its translation contract come from [pstack-t3](https://github.com/mariusflorescu/pstack-t3) by Marius Florescu, which bstack forked. `skills/deslop` comes from cursor/plugins `cursor-team-kit`. `skills/babysit-pr` comes from [tstack](https://github.com/t3dotgg/tstack) by Theo Browne. This port is not affiliated with Cursor or with the pstack author.

## License

MIT. [LICENSE](./LICENSE) keeps the upstream copyright notices.
