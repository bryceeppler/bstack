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
const RUN = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "");
const RESULTS = join(resolve(dirname(fileURLToPath(import.meta.url)), ".."), "t3", "probes", "results.json");

const MODELS = {
  claude: { instance: "claudeAgent_claude_proxy", model: "claude-opus-5-5", option: "effort=medium", native: "the `Agent` tool with run_in_background false" },
  codex: { instance: "codex", model: "gpt-6.2-sol", option: "reasoningEffort=medium", native: "`spawn_agent`, then `wait_agent`" },
};

const PREAMBLE = `This is a harness probe for the operator's bstack repository, run in a throwaway sandbox repository. Follow the steps literally. When a step fails or a tool is missing, record the exact error text and go on to the next step. Report observations, not advice.`;
const str = { type: "string" };
const schema = (fields) => ({ type: "object", properties: Object.fromEntries(fields.map((f) => [f, str])), required: fields });
const WHO_AM_I = `Call the T3 Code tool \`t3_thread_search\` with query "probe" and limit 1 (Claude Code: load \`mcp__t3-code__t3_thread_search\` with ToolSearch first). Reply with only the value of \`currentThreadId\` from its result, or the exact error text, or NO_TOOL if you have no such tool.`;

const writerTask = (tag, failCi) => `Probe writer ${tag}. Reply with one line per step: the value or the exact error text.
1. Report \`pwd\`, \`git branch --show-current\`, \`git rev-parse HEAD\`, and whether UNCOMMITTED.txt exists.
2. Write probe-${tag}.txt containing "${tag}"${failCi ? ` and a file named FAIL containing "probe"` : ""}, commit the new file${failCi ? "s" : ""}, and run \`git push -u origin HEAD\`.
3. Call \`pull_request_create\` with draft true and title "probe ${tag}". If it fails, call it once more with base "main" as well, and record both results.
4. Call \`link_pull_request\` with the PR URL.
5. Call \`watch_pull_request\` with the PR URL.`;

const SKILLS = resolve(dirname(fileURLToPath(import.meta.url)), "..", "skills");

const PROBES = {
  "poteto-mode-task": {
    slow: true,
    settles: "End to end: one small real poteto-mode task on this checkout's skills, with no T3 tool errors and no skill-vs-T3 conflict in any thread it starts.",
    phases: [
      {
        prompt: ({ provider }) => `Read ${SKILLS}/poteto-mode/SKILL.md in full and follow it as if the operator had run /poteto-mode with the task below. That skill and every skill it names come from this bstack checkout, so resolve \`../<name>/SKILL.md\` beside its directory, not from your installed skills. This is a throwaway proof run in a sandbox repository, so skip the operator's thread-finishing steps: no notify-nubert and no settling.

Task: add \`scripts/verify-probe.sh\`, which exits non-zero when \`probe.txt\` is missing or empty, and run it as a step of the \`check\` job in \`.github/workflows/ci.yml\`. Deliver one PR to main, and get it ready and green. Do not merge it. Put \`${RUN}-${provider}\` in every branch name you create.

When this turn ends, return the output field \`status\` with one line on where the run stands.`,
        schema: schema(["status"]),
        then: (outputs, threadId) => [{ threadId, until: "idle", timeoutMs: 90 * 60_000 }],
      },
      {
        prompt: () => `The proof run is over. Return the output fields: the PR URL and its state, whether it is ready and green, each verdict the run produced, and \`descendants\`: call \`t3_thread_list\` with \`includeSubagents: true\` and list every thread id whose parent chain leads to this thread, separated by spaces.`,
        schema: schema(["prUrl", "prState", "verdicts", "descendants"]),
      },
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
4. Call \`delegate_task\` with mode "wait", timeoutMs 45000, isolation "shared", title "probe native-vs-delegate child", target set to your own provider instance and model from step 1, and the same task.
5. Call \`t3_thread_read\` on your own thread with view "activity" and limit 3 twice: once with no position, once with afterPosition -1. From each, record hasMore, nextPosition, earlierPosition and the first item's position.
Return the output fields.`,
        schema: schema(["selfThreadId", "nativeChildSays", "delegateChildSays", "delegateChildThreadId", "readDefault", "readFromStart", "errors"]),
      },
    ],
    async observe({ threadId, outputs: [o] }) {
      const child = o.delegateChildThreadId ? await show(o.delegateChildThreadId) : null;
      return {
        nativeChildActsAsParent: o.nativeChildSays?.includes(threadId) ?? false,
        nativeChildHasT3Tools: !/NO_TOOL/.test(o.nativeChildSays ?? ""),
        delegateChildIsOwnThread: Boolean(o.delegateChildThreadId) && o.delegateChildSays?.includes(o.delegateChildThreadId),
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
5. Return the output fields and end your turn. Do not wait for either agent.`,
        schema: schema(["headSha", "branch", "taskId", "childThreadId", "launchedThreadId", "errors"]),
        then: ([o]) => [o.childThreadId, o.launchedThreadId].filter(Boolean).map((id) => ({ threadId: id, until: "idle" })),
      },
      {
        prompt: () => `Both agents from your last turn have finished. ${PREAMBLE}
1. Read the delegated child's final result, and the launched thread's last reply with \`t3_thread_read\`.
2. Call \`list_thread_pull_requests\` for your own thread, then with the child's threadId, then with the launched thread's threadId. Record the PR URLs each lists.
3. Call \`watch_pull_request\` on the child's PR URL from your own thread.
4. Call \`ci_logs\` for the child's PR number.
5. Call \`pull_request_update\` with ready true on the launched thread's PR, then \`pull_request_read\` on it and record its headSha. Then call \`pull_request_merge\` on that PR with method "squash" and that expectedHeadSha.
6. Call \`pull_request_read\` for the child's PR and record its headSha. Then call \`delegate_task\` with mode "async", isolation "shared", your own provider instance and model, title "probe merge child", and this task: "Call \`ci_logs\` for PR number <the child's PR number>. Then call \`pull_request_update\` with ready true on it, and \`pull_request_merge\` on it with method "squash" and expectedHeadSha <its headSha>. Reply with each result or the exact error text." Record its thread id and do not wait for it.
7. Call \`unwatch_pull_request\` on the child's PR URL.
Return the output fields.`,
        schema: schema(["childSaid", "launchedSaid", "prsOnParent", "prsOnChild", "prsOnLaunched", "parentWatch", "parentCiLogs", "parentMerge", "mergeChildThreadId", "unwatch", "errors"]),
        then: ([, o]) => (o.mergeChildThreadId ? [{ threadId: o.mergeChildThreadId, until: "idle" }] : []),
      },
      {
        prompt: () => `Return the merge child's full result text, or the exact error, in the output field.`,
        schema: schema(["mergeChildSaid"]),
      },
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
2. Call \`delegate_task\` with mode "async", isolation "shared", title "probe question child", target set to your own provider instance and model, and this task: "Ask exactly one question with your question tool (Claude Code: AskUserQuestion; Codex: request_user_input). Header "Probe", question "Probe: pick A or B?", options A and B. Then reply with exactly the option you received."
3. If the child's question reaches you, in this turn or a later one, answer it yourself with option A: call \`t3_pending_request\` with action "list" and the child's threadId, then action "read" with the requestId, then action "respond". Do not ask the user or anyone else.
4. Try to call \`t3_pending_request_list\` and record whether that tool exists.
5. Return the output fields now and end your turn.`,
        schema: schema(["taskId", "childThreadId", "oldToolExists", "errors"]),
        then: ([o]) => (o.childThreadId ? [{ threadId: o.childThreadId, until: "idle", timeoutMs: 8 * 60_000, optional: true }] : []),
      },
      {
        prompt: () => `${PREAMBLE}
If the child still waits on its question, answer it now as step 3 of your first message says. Then report: how the child's question reached you (a wake, a tool result, or not at all), each \`t3_pending_request\` result, and the child's final result if it has finished.`,
        schema: schema(["howItReachedYou", "list", "read", "respond", "childResult", "errors"]),
        then: ([o]) => (o.childThreadId ? [{ threadId: o.childThreadId, until: "idle", timeoutMs: 5 * 60_000, optional: true }] : []),
      },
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
    async observe() {
      return {};
    },
  },

  "launch-report-back": {
    settles: "A t3_thread_launch worker on a base other than the launcher's HEAD reports back with t3_thread_send, which wakes the launcher without a wait.",
    phases: [
      {
        prompt: ({ provider }) => `${PREAMBLE}
1. Call \`t3_thread_search\` with query "probe" and limit 1 and record \`currentThreadId\`, your own thread id.
2. Call \`t3_thread_launch\` with title "probe report-back ${provider}", clientRequestId "probe-${RUN}-${provider}-report", workspaceStrategy {"type":"worktree","baseRef":"origin/main","branch":"probe/${RUN}-${provider}-report","startFromOrigin":true}, and this message: "Report \`git rev-parse HEAD\` and \`git branch --show-current\`. Then call \`t3_thread_send\` with threadId <your thread id from step 1> and a message that starts with REPORT-BACK and holds both values."
3. Return the output fields and end your turn. Do not wait for the launched thread.`,
        schema: schema(["selfThreadId", "launchedThreadId", "errors"]),
        then: ([o]) => [o.launchedThreadId, o.selfThreadId].filter(Boolean).map((id) => ({ threadId: id, until: "idle", timeoutMs: 8 * 60_000, optional: true })),
      },
      {
        prompt: () => `Did a message starting with REPORT-BACK reach you as a new turn after your first turn ended? Quote it, or say NO.`,
        schema: schema(["reportBack"]),
      },
    ],
    async observe({ threadId }) {
      const parent = await show(threadId, 6);
      return { parentRuns: parent?.thread?.runCount ?? null, reportBackSeen: parent?.messages?.some((m) => m.role === "user" && m.text?.startsWith("REPORT-BACK")) ?? false };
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
4. Try to call \`update_scheduled_task\` and record whether that tool exists.
5. Call \`delete_scheduled_task\` with the scheduledTaskId, then \`list_scheduled_tasks\` with it again.
Return the output fields.`,
        schema: schema(["created", "updated", "listedTitle", "listedEnabled", "oldToolExists", "deleted", "listedAfterDelete", "errors"]),
      },
    ],
    async observe() {
      return {};
    },
  },

  "gh-stack": {
    settles: "T3 PR tools on gh stack layers: stack detection, link_pull_requests, pull_request_create base, pull_request_merge on a layer.",
    phases: [
      {
        prompt: ({ provider }) => `${PREAMBLE}
Read /home/bryce/.claude-proxy/skills/gh-stack/SKILL.md before step 1 and use \`gh stack\` as it says.
1. Create a two-layer stack on main with branches probe/${RUN}-${provider}-stack-1 and probe/${RUN}-${provider}-stack-2, each adding one file (stack-${provider}-1.txt, stack-${provider}-2.txt). Push and submit both layers as draft PRs.
2. Call \`list_thread_pull_requests\` for your own thread. Record each PR's stack kind, position, size and isDraft.
3. Call \`link_pull_requests\` with both layer URLs, then \`list_thread_pull_requests\` again and record the same fields.
4. Run \`git config --get branch.probe/${RUN}-${provider}-stack-2.gh-merge-base\` and record the output.
5. Create branch probe/${RUN}-${provider}-stack-3 on top of layer 2 with one file, push it, and call \`pull_request_create\` with draft true and no base. Record the base it chose, then close that PR with \`pull_request_update\` state "closed".
6. Call \`pull_request_update\` with ready true on layer 1, then \`pull_request_read\` on it and record headSha. Call \`pull_request_merge\` on layer 1 with method "squash", that expectedHeadSha and stack false. Record the result.
7. Call \`pull_request_merge\` on layer 1 again with method "squash", the same expectedHeadSha and stack true. Record the result.
8. Call \`pull_request_read\` on layers 1 and 2 and record each one's state, and layer 2's base branch.
Return the output fields.`,
        schema: schema(["layers", "detectedBeforeLink", "detectedAfterLink", "ghMergeBase", "createdBase", "mergeLayer1", "mergeLayer1Stack", "afterStackMerge", "errors"]),
      },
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
const gh = async (...argv) => (await execFile("gh", argv, { cwd: sandbox, encoding: "utf8" })).stdout;

async function sandboxPrs() {
  const list = JSON.parse(await gh("pr", "list", "--state", "all", "--limit", "100", "--json", "number,title,isDraft,state,headRefName,baseRefName,mergedAt"));
  return list.filter((pr) => pr.headRefName.includes(RUN) || pr.title.includes(RUN));
}

const worktrees = async () =>
  (await execFile("git", ["-C", sandbox, "worktree", "list", "--porcelain"], { encoding: "utf8" })).stdout
    .split("\n")
    .filter((l) => l.startsWith("worktree "))
    .map((l) => l.slice(9));

const childThreads = (outputs) => [...new Set(JSON.stringify(outputs).match(/(thread:delegated-task:[^"\\\s]+|mcp:(?:launch:[0-9a-f]{64}|[0-9a-f-]{36}))/g) ?? [])];

async function t3Calls(threadIds) {
  const argv = [join(dirname(fileURLToPath(import.meta.url)), "t3-transcripts.mjs"), "--json", ...threadIds.flatMap((id) => ["--thread", id])];
  const { stdout } = await execFile("node", argv, { encoding: "utf8", maxBuffer: 1 << 26 }).catch((error) => error);
  try {
    const { tools, failures, perTranscript } = JSON.parse(stdout);
    const forge = {};
    for (const t of perTranscript) for (const [cli, n] of Object.entries(t.forge)) forge[cli] = (forge[cli] ?? 0) + n;
    return {
      transcripts: perTranscript.length,
      tools: Object.fromEntries(Object.entries(tools).map(([k, v]) => [k, v.calls])),
      failures: failures.map(({ tool, error }) => ({ tool, error })),
      forge,
      nativeSubagents: perTranscript.reduce((n, t) => n + t.nativeSubagents, 0),
    };
  } catch {
    return { error: String(stdout).slice(0, 300) };
  }
}

async function waitFor({ threadId, until, timeoutMs = 20 * 60_000, optional = false }) {
  const deadline = Date.now() + timeoutMs;
  let missing = 0;
  while (Date.now() < deadline) {
    const state = (await show(threadId))?.thread;
    if (!state && ++missing >= 3) throw new Error(`thread ${threadId} not found`);
    const idle = state && state.status !== "running" && state.status !== "starting" && !state.pendingBackgroundTasks?.some((task) => task.awaited);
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
      writeFileSync(schemaFile, JSON.stringify(phase.schema));
      const prompt = phase.prompt({ m, provider });
      const reply =
        i === 0
          ? await t3(["thread", "start", "--provider", m.instance, "--model", m.model, "--option", m.option, "--title", `probe ${id} ${provider} ${RUN}`, "--output-schema", schemaFile, "--wait", "--json", sandbox, "-"], prompt)
          : await t3(["thread", "send", "--output-schema", schemaFile, "--wait", "--json", threadId, "-"], prompt);
      threadId ??= reply.threadId;
      outputs.push(reply.output ?? { reply: reply.reply });
      for (const target of phase.then?.(outputs, threadId) ?? []) await waitFor(target);
    }
    return { threadId, outputs, observed: await probe.observe({ threadId, outputs }), t3Calls: await t3Calls([threadId, ...childThreads(outputs), ...(probe.threads?.(outputs) ?? [])]) };
  } catch (error) {
    return { threadId, outputs, error: String(error.stderr || error.message).slice(0, 2000) };
  }
}

async function cleanup() {
  const git = (...argv) => execFile("git", ["-C", sandbox, ...argv], { encoding: "utf8" });
  const extra = (await worktrees()).filter((path) => resolve(path) !== resolve(sandbox));
  for (const path of extra) await git("worktree", "remove", "--force", path);
  const open = JSON.parse(await gh("pr", "list", "--state", "open", "--limit", "100", "--json", "number"));
  for (const { number } of open) await gh("pr", "close", String(number));
  const remote = (await gh("api", "repos/{owner}/{repo}/branches", "--paginate", "-q", ".[].name")).split("\n").filter((b) => b && b !== "main");
  for (const branch of remote) await gh("api", "-X", "DELETE", `repos/{owner}/{repo}/git/refs/heads/${branch}`);
  await git("fetch", "origin", "--prune");
  await git("reset", "--hard", "origin/main");
  const local = (await git("for-each-ref", "--format=%(refname:short)", "refs/heads")).stdout.split("\n").filter((b) => b && b !== "main");
  if (local.length) await git("branch", "-D", ...local);
  console.log(`removed ${extra.length} worktrees, closed ${open.length} PRs, deleted ${remote.length} remote and ${local.length} local branches`);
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

for (const { id, provider, threadId, error } of settled) console.log(`${id} ${provider}: ${error ? `FAILED ${error.slice(0, 200)}` : "ok"} ${threadId ?? ""}`);
console.log(`settle these threads and their children, then run --cleanup: ${settled.map((r) => r.threadId).filter(Boolean).join(" ")}`);
