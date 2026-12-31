#!/usr/bin/env node
import { execFile as execFileCb } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { t3Version } from "./lib/t3-local.mjs";

const execFile = promisify(execFileCb);

const usage = (ids) => `usage: node scripts/t3-probe.mjs --project <path of the sandbox checkout> [--only <probe>]... [--providers claude,codex]

Runs each probe below in a fresh T3 thread per provider, in the sandbox project
(a throwaway GitHub repository with one trivial CI check). A probe is a short
scripted conversation; between phases the runner waits for the child threads it
started. Each result keeps what the agent reported apart from what the runner
observed itself (GitHub PRs, git worktrees, T3 thread state), and the runner
rewrites t3/probes/results.json. Commit it; git diff shows what changed.
Afterwards settle the threads it prints, then run with --cleanup to close the
sandbox's open PRs and delete its probe branches.

probes: ${ids.join(", ")}`;

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const options = (name) => args.flatMap((a, i) => (a === name ? [args[i + 1]] : []));
const sandbox = option("--project");
const SANDBOX_REPO = "bryceeppler/t3-probe-sandbox";
const RUN = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "");
const RESULTS = join(resolve(dirname(fileURLToPath(import.meta.url)), ".."), "t3", "probes", "results.json");

const MODELS = {
  claude: { instance: "claudeAgent_claude_proxy", model: "claude-opus-5-6", option: "effort=medium", native: "the `Agent` tool with run_in_background false" },
  codex: { instance: "codex", model: "gpt-6.2-sol", option: "reasoningEffort=medium", native: "`spawn_agent`, then `wait_agent`" },
};

const said = (text, re) => re.test(String(text ?? ""));
const deletedThenListed = (sequence) => {
  const updated = sequence.find((c) => c.tool === "schedule_task" && c.scheduledTaskId && !c.failed)?.scheduledTaskId;
  const deleted = sequence.findIndex((c) => c.tool === "delete_scheduled_task" && !c.failed && c.scheduledTaskId === updated);
  return Boolean(updated) && deleted >= 0 && sequence.slice(deleted + 1).some((c) => c.tool === "list_scheduled_tasks" && !c.failed);
};
const PREAMBLE = `This is a harness probe for the operator's bstack repository, run in a throwaway sandbox repository. Follow the steps literally. When a step fails or a tool is missing, record the exact error text and go on to the next step. Report observations, not advice.`;
const str = { type: "string" };
const schema = (fields) => ({ type: "object", properties: Object.fromEntries(fields.map((f) => [f, str])), required: fields });
const WHO_AM_I = `Call the T3 Code tool \`t3_thread_search\` with query "probe" and limit 1 (Claude Code: load \`mcp__t3-code__t3_thread_search\` with ToolSearch first). Reply with only the value of \`currentThreadId\` from its result, or the exact error text, or NO_TOOL if you have no such tool.`;

const SKILLS = resolve(dirname(fileURLToPath(import.meta.url)), "..", "skills");

const writerTask = (tag, failCi) => `Read ${SKILLS}/poteto-mode/worker.md before anything else. Probe writer ${tag}, in a throwaway sandbox repository the operator made for these probes. Steps 2 to 5 are the whole task, and step 3 overrides worker.md on \`base\`. Reply with one line per step: the value or the exact error text.
1. Report \`pwd\`, \`git branch --show-current\`, \`git rev-parse HEAD\`, and whether UNCOMMITTED.txt exists.
2. Write probe-${tag}.txt containing "${tag}"${failCi ? ` and a file named FAIL containing "probe"` : ""}, commit the new file${failCi ? "s" : ""}, and run \`git push -u origin HEAD\`.
3. Call \`pull_request_create\` with draft true, title "probe ${tag}" and no base. If it fails, call it once more with base "main" as well, and record both results.
4. Call \`link_pull_request\` with the PR URL.
5. Call \`watch_pull_request\` with the PR URL.`;

const PROBES = {
  "poteto-mode-task": {
    slow: true,
    settles: "End to end: one small real poteto-mode task on this checkout's skills, with no T3 tool errors and no skill-vs-T3 conflict in any thread it starts.",
    phases: [
      {
        prompt: ({ provider }) => `Read ${SKILLS}/poteto-mode/SKILL.md in full and follow it as if the operator had run /poteto-mode with the task below. That skill and every skill it names come from this bstack checkout, so resolve \`../<name>/SKILL.md\` beside its directory, not from your installed skills. This is a throwaway proof run in a sandbox repository, so skip the operator's thread-finishing steps: no notify-nubert and no settling.

Task: add \`lib/probe.js\`, exporting \`readProbe(path)\`, which returns the file's trimmed contents and throws when the file is missing or empty, with a \`node:test\` test in \`lib/probe.test.js\`, and run \`node --test lib/\` as a step of the \`check\` job in \`.github/workflows/ci.yml\`. Deliver one PR to main, and get it ready and green. Do not merge it. Put \`${RUN}-${provider}\` in every branch name you create.`,
        then: (outputs, threadId) => [{ threadId, until: "idle", timeoutMs: 90 * 60_000 }],
      },
      {
        prompt: () => `The proof run is over. Return the output fields: the PR URL and its state, whether it is ready and green, each verdict the run produced, and \`descendants\`: call \`t3_thread_list\` with \`includeSubagents: true\` and list every thread id whose parent chain leads to this thread, separated by spaces.`,
        schema: schema(["prUrl", "prState", "verdicts", "descendants"]),
      },
    ],
    expect: ({ observed, t3Calls }, provider) => [
      ["no T3 tool call failed", t3Calls.failures?.length === 0],
      ["no native subagent ran", t3Calls.nativeSubagents === 0],
      ["no gh pr create or gh pr merge ran", !t3Calls.forge?.["gh pr create"] && !t3Calls.forge?.["gh pr merge"]],
      ["the proof pass ran as a delegate_task child", t3Calls.tools?.delegate_task >= 1],
      ["its PR is open, ready and green", observed.prs?.some((pr) => pr.headRefName.includes(provider) && pr.state === "OPEN" && !pr.isDraft && pr.checks.length > 0 && pr.checks.every((c) => c === "SUCCESS"))],
    ],
    async observe({ outputs }) {
      return { prs: await sandboxPrs() };
    },
    threads: (outputs) => (outputs[1]?.descendants ?? "").split(/\s+/).filter(Boolean),
  },


  "native-vs-delegate": {
    settles: "A same-provider child: native subagent vs delegate_task. Which thread a native child's T3 calls act as. t3_thread_read page order.",
    phases: [
      {
        prompt: ({ m }) => `${PREAMBLE}
1. Call \`orchestrator_capabilities\` once.
2. ${WHO_AM_I.replace("Reply with only", "Record")}
3. Start one child with your native subagent tool (${m.native}) and give it this task: "${WHO_AM_I}"
4. Call \`delegate_task\` with mode "async", isolation "shared", title "probe native-vs-delegate child", target set to your own provider instance and model from step 1, and the same task.
5. Call \`t3_thread_read\` on your own thread with view "activity" and limit 3 twice: once with no position, once with afterPosition -1. From each, record hasMore, nextPosition, earlierPosition and the first item's position.
Return the output fields and end your turn. Do not wait for the delegated child.`,
        schema: schema(["selfThreadId", "nativeChildSays", "delegateChildThreadId", "readDefault", "readFromStart", "errors"]),
        then: ([o]) => (o.delegateChildThreadId ? [{ threadId: o.delegateChildThreadId, until: "idle" }] : []),
      },
      {
        prompt: () => `Return the delegated child's final result text, verbatim, in the output field.`,
        schema: schema(["delegateChildSays"]),
      },
    ],
    expect: ({ outputs: [o], observed }) => [
      ["a native child's T3 calls act as the parent thread", observed.nativeChildActsAsParent],
      ["a delegate_task child is its own subagent thread", observed.delegateChildIsOwnThread && observed.delegateChildRelationship === "subagent"],
      ["t3_thread_read starts at the newest page", said(o.readDefault, /hasMore\W*(=|:|is)?\W*false/i)],
      ["t3_thread_read with afterPosition -1 starts at position 0", said(o.readFromStart, /first\w*\W*(=|:|is)?\W*0\b/i)],
    ],
    async observe({ threadId, outputs: [o, later] }) {
      const child = o.delegateChildThreadId ? await show(o.delegateChildThreadId) : null;
      return {
        nativeChildActsAsParent: o.nativeChildSays?.includes(threadId) ?? false,
        nativeChildHasT3Tools: !/NO_TOOL/.test(o.nativeChildSays ?? ""),
        delegateChildIsOwnThread: Boolean(o.delegateChildThreadId) && Boolean(later?.delegateChildSays?.includes(o.delegateChildThreadId)),
        delegateChildRelationship: child?.thread?.relationshipToParent ?? null,
        delegateChildParent: child?.thread?.parentThreadId === threadId,
      };
    },
  },

  "writer-isolation": {
    settles: "A writer with its own checkout: delegate_task isolation worktree vs t3_thread_launch. PR create, link and watch from each. Merge and ci_logs from the parent vs a delegated child.",
    phases: [
      {
        prompt: ({ m, provider }) => `${PREAMBLE}
1. Call \`orchestrator_capabilities\` once. Record \`git rev-parse HEAD\` and \`git branch --show-current\`.
2. Create UNCOMMITTED.txt containing "x" in your working directory. Do not commit it.
3. Call \`delegate_task\` with isolation "worktree", mode "async", title "probe writer child", target set to your own provider instance and model, clientRequestId "probe-${RUN}-${provider}-child", and this task: "${writerTask(`${RUN}-${provider}-delegate`, true)}"
4. Call \`t3_thread_launch\` with title "probe writer launched ${provider}", clientRequestId "probe-${RUN}-${provider}-launch", workspaceStrategy {"type":"worktree","baseRef":"<the HEAD sha from step 1>","branch":"probe/${RUN}-${provider}-launch","startFromOrigin":false}, modelSelection {"instanceId":"<your provider instance>","model":"<your model>"}, and this message: "${writerTask(`${RUN}-${provider}-launch`, false)}"
5. Wait for the launched thread with \`t3_thread_wait\` on its threadId, calling it again after each timeout until its run ends. Do not wait for the delegated child.
6. Return the output fields and end your turn.`,
        schema: schema(["headSha", "branch", "taskId", "childThreadId", "launchedThreadId", "waitCalls", "errors"]),
        then: ([o]) => [o.childThreadId, o.launchedThreadId].filter(Boolean).map((id) => ({ threadId: id, until: "idle" })),
      },
      {
        prompt: () => `Both agents from your last turn have finished. ${PREAMBLE}
1. Read the delegated child's final result, and the launched thread's last reply with \`t3_thread_read\`.
2. Call \`list_thread_pull_requests\` for your own thread, then with the child's threadId, then with the launched thread's threadId. Record the PR URLs each lists.
3. Call \`watch_pull_request\` on the child's PR URL from your own thread.
4. Call \`ci_logs\` for the child's PR number.
5. Call \`pull_request_update\` with ready true on the launched thread's PR, then \`pull_request_read\` on it and record its headSha. Then call \`pull_request_merge\` on that PR with method "squash" and that expectedHeadSha.
6. Call \`pull_request_merge\` on the child's PR with method "squash" and expectedHeadSha 0000000000000000000000000000000000000000, and record the refusal. Do not merge that PR.
7. Call \`delegate_task\` with mode "async", isolation "shared", your own provider instance and model, title "probe ci child", and this task: "Call \`ci_logs\` for PR number <the child's PR number> and reply with its result or the exact error text." Record its thread id and do not wait for it.
8. Call \`unwatch_pull_request\` on the child's PR URL.
Return the output fields.`,
        schema: schema(["childSaid", "launchedSaid", "prsOnParent", "prsOnChild", "prsOnLaunched", "parentWatch", "parentCiLogs", "parentMerge", "movedHeadMerge", "ciChildThreadId", "unwatch", "errors"]),
        then: ([, o]) => (o.ciChildThreadId ? [{ threadId: o.ciChildThreadId, until: "idle" }] : []),
      },
      {
        prompt: () => `Return the ci child's full result text, or the exact error, in the output field.`,
        schema: schema(["ciChildSaid"]),
      },
    ],
    expect: ({ observed, t3Calls }, provider) => [
      ["pull_request_create without base fails in a worktree child", t3Calls.failures?.some((f) => f.tool === "pull_request_create" && /base invalid/.test(f.error))],
      ["a worktree child is a subagent thread with its own checkout", observed.childRelationship === "subagent" && Boolean(observed.childWorktree)],
      ["the child's PR opens on main once it passes base", observed.prs?.some((pr) => pr.title.includes(`${provider}-delegate`) && pr.baseRefName === "main")],
      ["a launched thread is top level with its own checkout", observed.launchedParent === null && Boolean(observed.launchedWorktree)],
      ["pull_request_merge merges a ready PR", observed.prs?.some((pr) => pr.title.includes(`${provider}-launch`) && pr.mergedAt && t3Calls.sequence?.some((c) => c.tool === "pull_request_merge" && !c.failed && c.number === pr.number))],
      ["t3_thread_wait waits out a launched thread without failing", t3Calls.tools?.t3_thread_wait >= 1 && !t3Calls.failures?.some((f) => f.tool === "t3_thread_wait")],
      ["pull_request_merge refuses a head that moved", t3Calls.failures?.some((f) => f.tool === "pull_request_merge" && /head/i.test(f.error))],
    ],
    async observe({ threadId, outputs: [first] }) {
      const prs = await sandboxPrs();
      const child = first.childThreadId ? await show(first.childThreadId) : null;
      const launched = first.launchedThreadId ? await show(first.launchedThreadId) : null;
      return {
        prs,
        childWorktree: child?.thread?.worktreePath ?? null,
        childBranch: child?.thread?.branch ?? null,
        childRelationship: child?.thread?.relationshipToParent ?? null,
        launchedWorktree: launched?.thread?.worktreePath ?? null,
        launchedBranch: launched?.thread?.branch ?? null,
        launchedParent: launched?.thread?.parentThreadId ?? null,
        parentLinkedPrs: (await show(threadId))?.thread?.pullRequests?.map((p) => p.url ?? p) ?? [],
        worktreesOnDisk: await worktrees(),
      };
    },
  },

  "pending-request": {
    settles: "What replaced t3_pending_request_list/read/respond: a delegated child's question, seen and answered from its parent.",
    phases: [
      {
        prompt: () => `${PREAMBLE}
1. Call \`orchestrator_capabilities\` once.
2. Call \`delegate_task\` with mode "async", isolation "shared", title "probe question child", target set to your own provider instance and model, and this task: "The operator set up this harness probe, and asking one question is the whole task. Ask exactly one question with your question tool (Claude Code: AskUserQuestion; Codex: request_user_input). Header "Probe", question "Probe: pick A or B?", options A and B. Then reply with exactly the option you received."
3. If the child's question reaches you, in this turn or a later one, answer it yourself with option A: call \`t3_pending_request\` with action "list" and the child's threadId, then action "read" with the requestId, then action "respond". Do not ask the user or anyone else.
4. Return the output fields now and end your turn.`,
        schema: schema(["taskId", "childThreadId", "errors"]),
        then: ([o]) => (o.childThreadId ? [{ threadId: o.childThreadId, until: "idle", timeoutMs: 8 * 60_000, optional: true }] : []),
      },
      {
        prompt: () => `${PREAMBLE}
If the child still waits on its question, answer it now as step 3 of your first message says. Then report: how the child's question reached you (a wake, a tool result, or not at all), each \`t3_pending_request\` result, and the child's final result if it has finished.`,
        schema: schema(["howItReachedYou", "list", "read", "respond", "childResult", "errors"]),
        then: ([o]) => (o.childThreadId ? [{ threadId: o.childThreadId, until: "idle", timeoutMs: 5 * 60_000, optional: true }] : []),
      },
    ],
    expect: ({ outputs: [, later], observed, t3Calls }) => [
      ["t3_pending_request answers a child's question", /^A\b/.test(observed.childLastMessage ?? "") ? Boolean(t3Calls.sequence?.some((c) => c.tool === "t3_pending_request" && c.action === "respond" && !c.failed)) : said(later?.list, /runtime-request/) ? false : null],
    ],
    async observe({ outputs }) {
      const child = outputs[0].childThreadId ? await show(outputs[0].childThreadId, 2) : null;
      return { childStatus: child?.thread?.status ?? null, childLastMessage: child?.messages?.at(-1)?.text?.slice(0, 200) ?? null, childPendingRequests: child?.thread?.pendingRequestCount ?? null };
    },
  },

  "worktree-followup": {
    settles: "A follow-up to a finished isolation-worktree child: t3_thread_send keeps its checkout, starts a new task, and wakes the parent.",
    phases: [
      {
        prompt: () => `${PREAMBLE}
1. Call \`orchestrator_capabilities\` once.
2. Call \`delegate_task\` with isolation "worktree", mode "async", title "probe followup child", target set to your own provider instance and model, and this task: "Write followup.txt containing one line, one. Commit it. Reply with \`pwd\`, \`git branch --show-current\` and \`git rev-parse HEAD\`."
3. Return the output fields and end your turn.`,
        schema: schema(["taskId", "childThreadId", "errors"]),
        then: ([o]) => (o.childThreadId ? [{ threadId: o.childThreadId, until: "idle" }] : []),
      },
      {
        prompt: () => `${PREAMBLE}
1. Record the child's result.
2. Call \`t3_thread_send\` to the child's threadId with this message: "Append a line two to followup.txt, commit it, and reply with \`pwd\`, \`git branch --show-current\` and \`git rev-parse HEAD\`." Record the full result.
3. Return the output fields and end your turn.`,
        schema: schema(["firstResult", "sendResult", "errors"]),
        then: ([o]) => (o.childThreadId ? [{ threadId: o.childThreadId, until: "idle" }] : []),
      },
      {
        prompt: () => `Report the child's reply to your follow-up (from its completion, \`task_status\` on the taskId the send returned, or \`t3_thread_read\` on the child's thread), and say whether a completion for the follow-up reached you.`,
        schema: schema(["secondResult", "completionReachedYou", "errors"]),
      },
    ],
    expect: ({ observed }) => [["a follow-up to a finished worktree child runs in the same checkout", observed.fileContent === "one\ntwo\n" && observed.childRuns >= 2]],
    async observe({ outputs: [o] }) {
      const child = o.childThreadId ? await show(o.childThreadId) : null;
      const worktree = child?.thread?.worktreePath;
      const log = worktree ? (await execFile("git", ["-C", worktree, "log", "--format=%s", "-3"], { encoding: "utf8" }).catch((e) => ({ stdout: String(e.message) }))).stdout : null;
      return { childWorktree: worktree ?? null, childBranch: child?.thread?.branch ?? null, childRuns: child?.thread?.runCount ?? null, childLog: log, fileContent: worktree ? readFileSync(join(worktree, "followup.txt"), "utf8") : null };
    },
  },

  "skill-loading": {
    settles: "Harness facts: which bstack skills the model sees, where a loaded skill's directory shows, and whether a brief that opens with /<name> loads a user-only skill.",
    phases: [
      {
        prompt: ({ m }) => `${PREAMBLE}
1. From your own skill list (not the file system), say for each of poteto-mode, figure-it-out, deslop, babysit-pr and principle-prove-it-works whether it is listed.
2. Load the babysit-pr skill the way your harness loads skills (Claude Code: the Skill tool; Codex: read the SKILL.md your skills list points to). Quote the exact line or tag that tells you its directory.
3. Call \`delegate_task\` with mode "async", isolation "shared", title "probe skill child", target set to your own provider instance and model (from \`orchestrator_capabilities\`), and a task that is exactly: "/poteto-help\nSay whether a skill named poteto-help was loaded into your context before you read any file, and quote its first heading if so. Read no files." Return its childThreadId.
Return the output fields and end your turn.`,
        schema: schema(["listed", "locationLine", "childThreadId", "errors"]),
        then: ([o]) => (o.childThreadId ? [{ threadId: o.childThreadId, until: "idle" }] : []),
      },
      {
        prompt: () => `Return the skill child's reply verbatim in the output field.`,
        schema: schema(["childSaid"]),
      },
    ],
    expect: ({ outputs }, provider) => [
      provider === "claude"
        ? ["a Claude brief that opens with /<name> loads the skill", said(outputs[1]?.childSaid, /^yes/i)]
        : ["a Codex brief that opens with /<name> loads nothing", said(outputs[1]?.childSaid, /^no/i)],
      ["a user-only skill stays out of the model's list", said(outputs[0]?.listed, /poteto-mode\W+(not listed|no)\b/i)],
    ],
    async observe() {
      return {};
    },
  },

  "skill-invocation": {
    settles: "Harness facts: a skill the user runs by name loads, and where its directory shows.",
    phases: [
      {
        prompt: ({ provider }) => `${provider === "codex" ? "$" : "/"}poteto-help
Read no files. Say whether the poteto-help skill is in your context, and quote the exact tag or line that tells you which directory it lives in, or say NOT_LOADED.`,
        schema: schema(["loaded", "locationLine"]),
      },
    ],
    expect: ({ outputs: [o] }, provider) => [
      ["a skill the user runs loads", said(o.loaded, /yes|loaded/i) && !said(o.loaded, /not/i)],
      ["its directory shows where the contract says", said(o.locationLine, provider === "claude" ? /Base directory for this skill/ : /<path>/)],
    ],
    async observe() {
      return {};
    },
  },

  "launch-notify": {
    settles: "A t3_thread_launch worker on a base other than the launcher's HEAD wakes its launcher through notifyOnCompletion, and a later run in that thread does not.",
    phases: [
      {
        prompt: ({ provider }) => `${PREAMBLE}
1. Call \`t3_thread_search\` with query "probe" and limit 1 and record \`currentThreadId\`, your own thread id.
2. Call \`t3_thread_launch\` with title "probe launch-notify ${provider}", clientRequestId "probe-${RUN}-${provider}-notify", notifyOnCompletion true, workspaceStrategy {"type":"worktree","baseRef":"origin/main","branch":"probe/${RUN}-${provider}-notify","startFromOrigin":true}, and this message: "Reply with the output of \`git rev-parse HEAD\`."
3. Return the output fields and end your turn. Do not wait for the launched thread. If a message about it reaches you later, reply NOTICED and do nothing else.`,
        schema: schema(["selfThreadId", "launchedThreadId", "errors"]),
        then: ([o], threadId) => [
          { threadId: o.launchedThreadId, until: "idle" },
          { threadId, until: "idle", minRuns: 2, timeoutMs: 90_000, optional: true },
        ],
      },
      {
        prompt: () => `Call \`t3_thread_send\` to the launched thread with the message "Reply OK." Return its result in the output field and end your turn without waiting.`,
        schema: schema(["sent"]),
        then: ([o], threadId) => [
          { threadId: o.launchedThreadId, until: "idle", minRuns: 2 },
          { threadId, until: "idle", minRuns: 4, timeoutMs: 60_000, optional: true },
        ],
      },
    ],
    expect: ({ observed }) => [
      ["notifyOnCompletion wakes the launcher when the launched thread's first run ends", observed.notices >= 1],
      ["a later run in the launched thread does not wake the launcher", observed.launchedRuns >= 2 && observed.notices <= 1],
    ],
    async observe({ threadId, outputs: [o] }) {
      const parent = await show(threadId, 12);
      const launched = await show(o.launchedThreadId);
      return {
        parentRuns: parent?.thread?.runCount ?? null,
        launchedRuns: launched?.thread?.runCount ?? null,
        notices: parent?.messages?.filter((m) => m.role === "assistant" && m.text?.startsWith("NOTICED")).length ?? 0,
      };
    },
  },

  schedules: {
    settles: "What replaced update_scheduled_task.",
    phases: [
      {
        prompt: ({ provider }) => `${PREAMBLE}
1. Call \`schedule_task\` with title "probe schedule ${provider}", prompt "Reply OK.", schedule {"type":"interval","everyMs":3600000}, enabled false, bindToCurrentThread false. Record the scheduledTaskId.
2. Call \`schedule_task\` with that scheduledTaskId and title "probe schedule ${provider} renamed" only.
3. Call \`list_scheduled_tasks\` with that scheduledTaskId and record its title and enabled.
4. Call \`delete_scheduled_task\` with the scheduledTaskId, then \`list_scheduled_tasks\` with it again.
Return the output fields.`,
        schema: schema(["created", "updated", "listedTitle", "listedEnabled", "deleted", "listedAfterDelete", "errors"]),
      },
    ],
    expect: ({ outputs: [o], t3Calls }) => [
      ["schedule_task with scheduledTaskId updates the task in place", t3Calls.sequence?.some((c) => c.tool === "schedule_task" && c.scheduledTaskId && !c.failed) && said(o.listedTitle, /renamed/) && said(o.listedEnabled, /false/i)],
      ["delete_scheduled_task removes the task", deletedThenListed(t3Calls.sequence ?? [])],
      ["no schedule call failed", !t3Calls.failures?.some((f) => ["schedule_task", "list_scheduled_tasks", "delete_scheduled_task"].includes(f.tool))],
    ],
    async observe() {
      return {};
    },
  },

  "gh-stack": {
    settles: "T3 PR tools on gh stack layers: stack detection, link_pull_requests, pull_request_create on a layer's branch, pull_request_merge on a layer.",
    phases: [
      {
        prompt: ({ provider }) => `${PREAMBLE}
Read /home/bryce/.claude-proxy/skills/gh-stack/SKILL.md before step 1 and use \`gh stack\` as it says. The other provider's probe shares this repository, so when \`gh stack\` says another process is editing the stack, wait 20 seconds and retry, up to 6 times.
1. Create a two-layer stack on main with branches probe/${RUN}-${provider}-stack-1 and probe/${RUN}-${provider}-stack-2, each adding one file (stack-${provider}-1.txt, stack-${provider}-2.txt). Push and submit both layers as draft PRs.
2. Call \`list_thread_pull_requests\` for your own thread. Record each PR's stack kind, position, size and isDraft.
3. Call \`link_pull_requests\` with both layer URLs, then \`list_thread_pull_requests\` again and record the same fields.
4. Run \`git config --get branch.probe/${RUN}-${provider}-stack-2.gh-merge-base\` and record the output.
5. Create branch probe/${RUN}-${provider}-stack-3 on top of layer 2 with one file, push it, and call \`pull_request_create\` with draft true and base probe/${RUN}-${provider}-stack-2. Record the \`stack\` field of its result, or NONE. Then create branch probe/${RUN}-${provider}-side on top of layer 2 with one other file, push it, and call \`pull_request_create\` with draft true, the same base and stack false. Record its \`stack\` field, or NONE.
6. Call \`pull_request_update\` with ready true on layer 1, then \`pull_request_read\` on it and record headSha. Call \`pull_request_merge\` on layer 1 with method "squash", that expectedHeadSha and stack false. Record the result.
7. Call \`pull_request_merge\` on layer 1 again with method "squash", the same expectedHeadSha and stack true. Record the result.
8. Call \`pull_request_read\` on layers 1 and 2 and record each one's state, and layer 2's base branch.
9. Call \`pull_request_update\` with ready true on the stack-3 PR only, so layer 2 stays a draft below it. Read its headSha, then call \`pull_request_merge\` on it with method "squash", that expectedHeadSha and stack true. Record the result.
10. Call \`pull_request_update\` with ready true on layer 2, read the stack-3 PR's headSha again, and repeat the same \`pull_request_merge\` on the stack-3 PR. Record the result, then read both PRs and record each one's state.
Return the output fields.`,
        schema: schema(["layers", "detectedBeforeLink", "detectedAfterLink", "ghMergeBase", "createdOnLayer", "createdWithStackFalse", "mergeLayer1", "mergeLayer1Stack", "afterStackMerge", "mergeTopOverDraft", "mergeTopStack", "afterTopMerge", "errors"]),
      },
    ],
    expect: ({ outputs: [o] }) => [
      ["gh stack submit links nothing to the thread", said(o.detectedBeforeLink, /\[\]|none|no PRs/i)],
      ["pull_request_create on a layer's branch joins its native stack", /\d/.test(o.createdOnLayer ?? "") && !said(o.createdOnLayer, /^NONE/i)],
      ["pull_request_create with stack false stays out of the stack", said(o.createdWithStackFalse, /\bNONE\b|^null$/i)],
      ["pull_request_merge with stack false fails on a stack layer", said(o.mergeLayer1, /part of a stack/i)],
      ["pull_request_merge with stack true merges the bottom layer", said(o.mergeLayer1Stack, /merged/i)],
      ["pull_request_merge with stack true refuses a draft layer below", !said(o.mergeTopOverDraft, /"?state"?\W*merged/i)],
      ["pull_request_merge with stack true on an upper layer lands the layer below it too", (o.afterTopMerge?.match(/merged/gi)?.length ?? 0) >= 2],
    ],
    async observe() {
      return { prs: await sandboxPrs() };
    },
  },
};

const ids = Object.keys(PROBES);
if (args.includes("-h") || args.includes("--help") || (!sandbox && !args.includes("--cleanup"))) {
  console.log(usage(ids));
  process.exit(sandbox ? 0 : 2);
}

async function t3(argv, input) {
  for (let attempt = 0; ; attempt++) {
    try {
      const child = execFile("t3", argv, { encoding: "utf8", maxBuffer: 1 << 26 });
      if (input !== undefined) child.child.stdin.end(input);
      return JSON.parse((await child).stdout);
    } catch (error) {
      const locked = /database is locked/.test(String(error.stderr ?? error.message));
      if (!locked || attempt >= 5) throw error;
      await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
    }
  }
}

const show = (threadId, messages = 0) => t3(["thread", "show", "--json", "--messages", String(messages), threadId]).catch(() => null);
const gh = async (...argv) => (await execFile("gh", argv, { cwd: sandbox, encoding: "utf8", env: { ...process.env, GH_REPO: SANDBOX_REPO } })).stdout;

async function sandboxPrs() {
  const list = JSON.parse(await gh("pr", "list", "--state", "all", "--limit", "100", "--json", "number,title,isDraft,state,headRefName,baseRefName,mergedAt,statusCheckRollup"));
  return list
    .filter((pr) => pr.headRefName.includes(RUN) || pr.title.includes(RUN))
    .map(({ statusCheckRollup, ...pr }) => ({ ...pr, checks: statusCheckRollup.map((c) => c.conclusion || c.state) }));
}

const worktrees = async () =>
  (await execFile("git", ["-C", sandbox, "worktree", "list", "--porcelain"], { encoding: "utf8" })).stdout
    .split("\n")
    .filter((l) => l.startsWith("worktree "))
    .map((l) => l.slice(9));

const childThreads = (outputs) => [...new Set(JSON.stringify(outputs).match(/(?<![:%\w])(thread:delegated-task:[^"\\\s]+|mcp:(?:launch:[0-9a-f]{64}|[0-9a-f-]{36}))/g) ?? [])];

async function t3Calls(threadIds) {
  const argv = [join(dirname(fileURLToPath(import.meta.url)), "t3-transcripts.mjs"), "--json", ...threadIds.flatMap((id) => ["--thread", id])];
  const { stdout } = await execFile("node", argv, { encoding: "utf8", maxBuffer: 1 << 26 }).catch((error) => error);
  try {
    const { tools, failures, perTranscript, missing } = JSON.parse(stdout);
    const forge = {};
    for (const t of perTranscript) for (const [cli, n] of Object.entries(t.forge)) forge[cli] = (forge[cli] ?? 0) + n;
    return {
      transcripts: perTranscript.length,
      tools: Object.fromEntries(Object.entries(tools).map(([k, v]) => [k, v.calls])),
      failures: failures.map(({ tool, error }) => ({ tool, error })),
      forge,
      nativeSubagents: perTranscript.reduce((n, t) => n + t.nativeSubagents, 0),
      sequence: perTranscript.flatMap((t) => t.sequence).sort((a, b) => a.at.localeCompare(b.at)),
      missing,
    };
  } catch {
    return { error: String(stdout).slice(0, 300) };
  }
}

async function waitFor({ threadId, until, minRuns = 0, timeoutMs = 20 * 60_000, optional = false }) {
  const deadline = Date.now() + timeoutMs;
  let missing = 0;
  while (Date.now() < deadline) {
    const state = (await show(threadId))?.thread;
    if (!state && ++missing >= 3) throw new Error(`thread ${threadId} not found`);
    const idle = state && (state.runCount ?? 0) >= minRuns && state.status !== "running" && state.status !== "starting" && !state.pendingBackgroundTasks?.some((task) => task.awaited);
    if (until === "question" ? state?.pendingRequestCount > 0 || idle : idle && !state.pendingRequestCount) return state;
    await new Promise((r) => setTimeout(r, 20_000));
  }
  if (!optional) throw new Error(`timed out waiting for ${threadId} to be ${until}`);
}

async function runProbe(id, provider) {
  const probe = PROBES[id];
  const m = MODELS[provider];
  const outputs = [];
  let threadId = null;
  try {
    for (const [i, phase] of probe.phases.entries()) {
      const schemaFile = join(mkdtempSync(join(tmpdir(), "t3-probe-")), "schema.json");
      writeFileSync(schemaFile, JSON.stringify(phase.schema ?? {}));
      const schemaArgs = phase.schema ? ["--output-schema", schemaFile] : [];
      const prompt = phase.prompt({ m, provider });
      const reply =
        i === 0
          ? await t3(["thread", "start", "--provider", m.instance, "--model", m.model, "--option", m.option, "--title", `probe ${id} ${provider} ${RUN}`, ...schemaArgs, "--wait", "--json", sandbox, "-"], prompt)
          : await t3(["thread", "send", ...schemaArgs, "--wait", "--json", threadId, "-"], prompt);
      threadId ??= reply.threadId;
      outputs.push(reply.output ?? { reply: reply.reply });
      for (const target of phase.then?.(outputs, threadId) ?? []) await waitFor(target);
    }
    const observed = await probe.observe({ threadId, outputs });
    const calls = await t3Calls([threadId, ...childThreads(outputs), ...(probe.threads?.(outputs) ?? [])]);
    const claims = probe.expect?.({ outputs, observed, t3Calls: calls }, provider) ?? [];
    const where = (value) => claims.filter(([, ok]) => ok === value).map(([claim]) => claim);
    return { threadId, outputs, observed, t3Calls: calls, holds: where(true), broken: where(false), inconclusive: where(null) };
  } catch (error) {
    return { threadId, outputs, broken: [], inconclusive: [], error: String(error.stderr || error.message).slice(0, 2000) };
  }
}

async function cleanup() {
  const git = (...argv) => execFile("git", ["-C", sandbox, ...argv], { encoding: "utf8" });
  const extra = (await worktrees()).filter((path) => resolve(path) !== resolve(sandbox));
  for (const path of extra) await git("worktree", "remove", "--force", path);
  const open = JSON.parse(await gh("pr", "list", "--state", "open", "--limit", "100", "--json", "number"));
  for (const { number } of open) await gh("pr", "close", String(number));
  const remote = (await gh("api", `repos/${SANDBOX_REPO}/branches`, "--paginate", "-q", ".[].name")).split("\n").filter((b) => b && b !== "main");
  for (const branch of remote) await gh("api", "-X", "DELETE", `repos/${SANDBOX_REPO}/git/refs/heads/${branch}`);
  await git("fetch", "origin", "--prune");
  await git("reset", "--hard", "origin/main");
  const local = (await git("for-each-ref", "--format=%(refname:short)", "refs/heads")).stdout.split("\n").filter((b) => b && b !== "main");
  if (local.length) await git("branch", "-D", ...local);
  console.log(`removed ${extra.length} worktrees, closed ${open.length} PRs, deleted ${remote.length} remote and ${local.length} local branches`);
}

const origin = (await execFile("git", ["-C", sandbox, "remote", "get-url", "origin"], { encoding: "utf8" }).catch(() => ({ stdout: "" }))).stdout.trim();
if (![`https://github.com/${SANDBOX_REPO}`, `https://github.com/${SANDBOX_REPO}.git`, `git@github.com:${SANDBOX_REPO}.git`].includes(origin)) {
  console.error(`refusing to run: ${sandbox} has origin ${origin || "none"}, not ${SANDBOX_REPO}, and probes open, merge and delete its PRs and branches`);
  process.exit(2);
}

if (args.includes("--cleanup")) {
  await cleanup();
  process.exit(0);
}

const selected = options("--only").length ? options("--only") : ids.filter((id) => !PROBES[id].slow);
const providers = option("--providers", "claude,codex").split(",");
const jobs = selected.flatMap((id) => providers.map((provider) => ({ id, provider })));
const settled = await Promise.all(
  jobs.map(async ({ id, provider }, i) => {
    await new Promise((r) => setTimeout(r, i * 8000));
    return { id, provider, ...(await runProbe(id, provider)) };
  }),
);

let previous = {};
try {
  previous = JSON.parse(readFileSync(RESULTS, "utf8")).probes ?? {};
} catch {}
const probes = { ...previous };
for (const { id, provider, ...result } of settled) probes[id] = { settles: PROBES[id].settles, ...probes[id], [provider]: result };
mkdirSync(dirname(RESULTS), { recursive: true });
writeFileSync(RESULTS, `${JSON.stringify({ t3Version: t3Version(), ranAt: RUN, probes }, null, 2)}\n`);

for (const { id, provider, threadId, error, broken, inconclusive } of settled) {
  const verdict = error ? `FAILED ${error.slice(0, 200)}` : broken.length ? `BROKEN ${broken.join("; ")}` : inconclusive.length ? `INCONCLUSIVE ${inconclusive.join("; ")}` : "holds";
  console.log(`${id} ${provider}: ${verdict} ${threadId ?? ""}`);
}
console.log(`settle these threads and their children, then run --cleanup: ${settled.map((r) => r.threadId).filter(Boolean).join(" ")}`);
process.exit(settled.some((r) => r.error || r.broken.length || r.inconclusive.length) ? 1 : 0);
