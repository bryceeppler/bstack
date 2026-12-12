#!/usr/bin/env node
import { createReadStream, existsSync, statSync } from "node:fs";
import { createInterface } from "node:readline";
import { execFileSync } from "node:child_process";
import { CLAUDE_ROOT, CODEX_ARCHIVE, CODEX_ROOT, transcriptsForThread } from "./lib/t3-local.mjs";

const usage = `usage: node scripts/t3-transcripts.mjs [--since YYYY-MM-DD] [--bstack] [--json] [--thread <t3 thread id>]... [<transcript.jsonl>]...

Scans Claude Code and Codex transcripts for T3 tool calls, their errors, and the
retries that followed. With no files or threads it scans every transcript under
~/.claude/projects and ~/.codex/sessions modified since --since.
--thread finds a T3 thread's transcripts through T3's provider event log.
--bstack keeps only transcripts that loaded a bstack skill.
Exits 1 when any T3 tool call failed.`;

const args = process.argv.slice(2);
if (args.includes("-h") || args.includes("--help")) {
  console.log(usage);
  process.exit(0);
}
const flag = (name) => args.includes(name);
const values = (name) => args.flatMap((a, i) => (a === name ? [args[i + 1]] : []));
const since = new Date(values("--since")[0] ?? "2026-10-10");
const threads = values("--thread");
const files = args.filter((a, i) => !a.startsWith("--") && !["--since", "--thread"].includes(args[i - 1]));

const BSTACK_MARKER = /poteto-mode\/(SKILL|worker)\.md|skills\/(poteto-mode|babysit-pr|swarm|arena|interrogate|figure-it-out)\//;
const NATIVE_SUBAGENT = { claude: new Set(["Agent", "Task"]), codex: new Set(["spawn_agent"]) };
const FORGE_CLI = /\bgh (pr (?:create|merge|view|ready|checks|edit|close)|run (?:view|rerun|watch)|stack [a-z]+|api)\b/g;

function rgFiles(root, ...patterns) {
  if (!existsSync(root)) return [];
  try {
    return execFileSync("rg", ["-l", "--glob", "*.jsonl", ...patterns.flatMap((p) => ["-e", p]), root], { encoding: "utf8", maxBuffer: 1 << 28 })
      .split("\n")
      .filter((f) => f && existsSync(f) && statSync(f).mtime >= since);
  } catch (error) {
    if (error.status === 1) return [];
    throw error;
  }
}

const errorText = (content) =>
  (Array.isArray(content) ? content.map((c) => c.text ?? "").join(" ") : String(content ?? "")).replace(/\s+/g, " ").slice(0, 400);

async function scan(file) {
  const provider = file.includes("/rollout-") ? "codex" : "claude";
  const calls = [];
  const pending = new Map();
  let bstack = false;
  let nativeSubagents = 0;
  const forge = {};
  const countForge = (command) => {
    for (const [, cli] of String(command ?? "").matchAll(FORGE_CLI)) forge[`gh ${cli}`] = (forge[`gh ${cli}`] ?? 0) + 1;
  };
  const lines = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
  for await (const line of lines) {
    if (!bstack && BSTACK_MARKER.test(line)) bstack = true;
    const relevant =
      provider === "claude"
        ? line.includes('"tool_use"') || line.includes('"tool_result"')
        : line.includes('"McpToolCall"') || line.includes("mcp_tool_call_end") || line.includes("spawn_agent") || line.includes('"CommandExecution"') || line.includes("is not a function");
    if (!relevant) continue;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    const at = record.timestamp ?? "";
    if (provider === "claude") {
      const content = record.message?.content;
      if (!Array.isArray(content)) continue;
      for (const item of content) {
        if (item.type === "tool_use") {
          if (NATIVE_SUBAGENT.claude.has(item.name)) nativeSubagents++;
          if (item.name === "Bash") countForge(item.input?.command);
          if (!item.name?.startsWith("mcp__t3-code__")) continue;
          const call = { id: item.id, tool: item.name.slice("mcp__t3-code__".length), at, args: item.input, error: null };
          pending.set(item.id, call);
          calls.push(call);
        } else if (item.type === "tool_result" && pending.has(item.tool_use_id)) {
          if (item.is_error) pending.get(item.tool_use_id).error = errorText(item.content);
          pending.delete(item.tool_use_id);
        }
      }
    } else {
      const payload = record.payload ?? {};
      if (payload.type === "item_completed" && payload.item?.type === "McpToolCall" && payload.item.server?.startsWith("t3-code")) {
        const result = payload.item.result ?? {};
        const failed = payload.item.status === "failed" || result.isError || payload.item.error;
        calls.push({ id: payload.item.id, tool: payload.item.tool, at, args: payload.item.arguments, error: failed ? errorText(payload.item.error?.message ?? result.content) : null });
      } else if (payload.type === "mcp_tool_call_end" && payload.invocation?.server?.startsWith("t3-code")) {
        const err = payload.result?.Err ?? (payload.result?.Ok?.isError ? payload.result.Ok.content : null);
        calls.push({ id: payload.call_id, tool: payload.invocation.tool, at, args: payload.invocation.arguments, error: err ? errorText(err) : null });
      } else if (payload.type === "custom_tool_call_output") {
        const text = JSON.stringify(payload.output ?? "");
        for (const [, tool] of text.matchAll(/mcp__t3_code(?:_direct)?__([a-z0-9_]+) is not a function/g)) {
          calls.push({ id: `${payload.call_id}:${tool}`, tool, at, args: {}, error: "no such T3 tool" });
        }
      } else if (payload.type === "item_completed" && payload.item?.type === "CommandExecution") {
        countForge([payload.item.command].flat().join(" "));
      } else if (payload.type === "item_completed" && JSON.stringify(payload.item ?? {}).includes('"spawn_agent"')) {
        nativeSubagents++;
      }
    }
  }
  calls.forEach((call, i) => {
    call.retried = Boolean(call.error) && calls.slice(i + 1, i + 4).some((next) => next.tool === call.tool);
  });
  return { file, provider, bstack, nativeSubagents, forge, calls };
}

const missing = [];
const targets = new Set([
  ...files,
  ...threads.flatMap((id) => {
    try {
      return transcriptsForThread(id);
    } catch {
      missing.push(id);
      return [];
    }
  }),
]);
const discovered = files.length || threads.length
  ? [...targets]
  : [
      ...new Set([
        ...rgFiles(CLAUDE_ROOT, "mcp__t3-code__"),
        ...[CODEX_ROOT, CODEX_ARCHIVE].flatMap((root) => rgFiles(root, '"server":"t3-code', "mcp__t3_code[a-z_]*__[a-z0-9_]+ is not a function")),
      ]),
    ];

const results = [];
for (const file of discovered.filter((f) => existsSync(f))) {
  const result = await scan(file).catch((error) => (error.code === "ENOENT" ? null : Promise.reject(error)));
  if (!result) continue;
  if (!flag("--bstack") || result.bstack) results.push(result);
}

const byTool = new Map();
const failures = [];
const seen = new Set();
for (const { file, provider, calls } of results) {
  for (const call of calls) {
    if (seen.has(call.id)) continue;
    seen.add(call.id);
    const row = byTool.get(call.tool) ?? { calls: 0, errors: 0, retried: 0 };
    row.calls++;
    if (call.error) {
      row.errors++;
      if (call.retried) row.retried++;
      failures.push({ tool: call.tool, provider, at: call.at, file, error: call.error, args: JSON.stringify(call.args ?? {}).slice(0, 300) });
    }
    byTool.set(call.tool, row);
  }
}

if (flag("--json")) {
  const perTranscript = results.map(({ file, provider, nativeSubagents, forge, calls }) => ({
    file,
    provider,
    nativeSubagents,
    forge,
    sequence: calls.map(({ at, tool, args, error }) => ({ at, tool, action: args?.action, number: args?.number, scheduledTaskId: args?.scheduledTaskId, failed: Boolean(error) })),
    t3: calls.reduce((counts, c) => ({ ...counts, [c.tool]: (counts[c.tool] ?? 0) + 1 }), {}),
  }));
  console.log(JSON.stringify({ since, transcripts: results.length, missing, tools: Object.fromEntries(byTool), failures, perTranscript }, null, 2));
} else {
  console.log(`${results.length} transcripts, ${failures.length} failed T3 tool calls${missing.length ? `, no transcript for ${missing.join(" ")}` : ""}`);
  console.log("tool\tcalls\terrors\tretried");
  for (const [tool, row] of [...byTool].sort((a, b) => b[1].errors - a[1].errors || b[1].calls - a[1].calls)) {
    console.log(`${tool}\t${row.calls}\t${row.errors}\t${row.retried}`);
  }
  for (const f of failures) console.log(`\n[${f.provider}] ${f.tool} ${f.at}\n  ${f.file}\n  args: ${f.args}\n  error: ${f.error}`);
}
process.exit(failures.length ? 1 : 0);
