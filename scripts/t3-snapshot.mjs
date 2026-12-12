#!/usr/bin/env node
import { createReadStream, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { t3Version, transcriptsForThread } from "./lib/t3-local.mjs";

const usage = `usage: node scripts/t3-snapshot.mjs --project <T3 project id or path> [--claude <instance>/<model>] [--codex <instance>/<model>]

Starts one fresh Claude thread and one fresh Codex thread in the project and
rewrites t3/snapshot/ from what their transcripts recorded:
  tools.json          every T3 tool, which provider sees it, its input parameters
                      (from the schemas Claude was offered) and the result fields
                      of the read-only tools the Claude thread calls
  guidance.claude.md  the system-prompt text T3 injected into the Claude thread
  guidance.codex.md   the developer text T3 injected into the Codex thread
Commit the result; git diff shows what T3 changed. Settle the threads it prints.`;

const args = process.argv.slice(2);
if (args.includes("-h") || args.includes("--help") || !args.includes("--project")) {
  console.log(usage);
  process.exit(args.includes("--project") ? 0 : 2);
}
const option = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const OUT = join(resolve(dirname(fileURLToPath(import.meta.url)), ".."), "t3", "snapshot");
const project = option("--project");
const today = new Date().toLocaleDateString("en-CA");

const RESULT_PROBES = {
  orchestrator_capabilities: {},
  t3_thread_list: { limit: 1 },
  list_scheduled_tasks: {},
  list_thread_pull_requests: {},
};

const CLAUDE_PROMPT = `T3 snapshot capture. Do only these steps.
1. Load the schema of every \`mcp__t3-code__*\` tool in your deferred tools, including those announced in later system reminders, with ToolSearch \`select:\` queries of at most 20 comma-separated names each and max_results 20. Load each name once.
2. Call each of these read-only tools once, with exactly these arguments: ${Object.entries(RESULT_PROBES)
  .map(([tool, input]) => `\`${tool}\` ${JSON.stringify(input)}`)
  .join(", ")}. Then call \`t3_thread_read\` once with \`view: "activity"\`, \`limit: 2\` and the \`threadId\` of the thread \`t3_thread_list\` returned.
3. Return \`loaded\`, the number of tools you loaded in step 1.`;

const CODEX_PROMPT = `List the names of the T3 Code tools available to you. Run this once with your exec tool and return \`toolCount\`, the number of names it printed:

text(ALL_TOOLS.map((t) => t.name).filter((n) => n.startsWith("mcp__t3_code")).join("\\n"));`;

const PROVIDERS = {
  claude: { target: option("--claude", "claudeAgent_claude_proxy/claude-opus-5-5"), effort: "effort=low", prompt: CLAUDE_PROMPT, schema: { type: "object", properties: { loaded: { type: "number" } }, required: ["loaded"] } },
  codex: { target: option("--codex", "codex/gpt-6.2-sol"), effort: "reasoningEffort=low", prompt: CODEX_PROMPT, schema: { type: "object", properties: { toolCount: { type: "number" } }, required: ["toolCount"] } },
};

function retryLocked(run) {
  for (let attempt = 0; ; attempt++) {
    try {
      return run();
    } catch (error) {
      if (attempt >= 5 || !/database is locked/.test(String(error.stderr))) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000 * (attempt + 1));
    }
  }
}

function startThread(name, { target, effort, prompt, schema }) {
  const [instance, ...model] = target.split("/");
  const schemaFile = join(mkdtempSync(join(tmpdir(), "t3-snapshot-")), "schema.json");
  writeFileSync(schemaFile, JSON.stringify(schema));
  const argv = ["thread", "start", "--provider", instance, "--model", model.join("/"), "--option", effort, "--title", `t3 snapshot ${name} ${today}`, "--output-schema", schemaFile, "--wait", "--json", project, "-"];
  const out = retryLocked(() => execFileSync("t3", argv, { input: prompt, encoding: "utf8", maxBuffer: 1 << 26, stdio: ["pipe", "pipe", "pipe"] }));
  const { threadId } = JSON.parse(out);
  if (!threadId) throw new Error(`${name}: no thread id in ${out.slice(0, 400)}`);
  return threadId;
}

async function* records(threadId) {
  for (const file of transcriptsForThread(threadId)) {
    for await (const line of createInterface({ input: createReadStream(file), crlfDelay: Infinity })) {
      try {
        yield JSON.parse(line);
      } catch {}
    }
  }
}

function keyPaths(value) {
  const paths = new Set();
  const visit = (node, path) => {
    if (Array.isArray(node)) return node.forEach((item) => visit(item, path));
    if (!node || typeof node !== "object") return;
    for (const [key, sub] of Object.entries(node)) {
      const next = path ? `${path}.${key}` : key;
      paths.add(next);
      visit(sub, next);
    }
  };
  visit(value, "");
  return [...paths].sort();
}

function schemaParams(schema) {
  const paths = new Set();
  const values = new Set();
  const visit = (node, path) => {
    if (!node || typeof node !== "object") return;
    for (const value of [...(node.enum ?? []), ...(typeof node.const === "string" ? [node.const] : [])]) if (typeof value === "string") values.add(value);
    for (const alt of [...(node.anyOf ?? []), ...(node.oneOf ?? []), ...(node.allOf ?? [])]) visit(alt, path);
    if (node.items) visit(node.items, path);
    for (const [key, sub] of Object.entries(node.properties ?? {})) {
      const next = path ? `${path}.${key}` : key;
      paths.add(next);
      visit(sub, next);
    }
  };
  visit(schema, "");
  return { params: [...paths].sort(), values: [...values].sort() };
}

async function claudeCapture(threadId) {
  const tools = {};
  const calls = new Map();
  let guidance = [];
  for await (const record of records(threadId)) {
    const attachment = record.attachment ?? {};
    const offered = attachment.type === "deferred_tools_record" ? attachment.entries : record.type === "api-request-shape" ? record.shape?.tools : null;
    for (const entry of offered ?? []) {
      if (entry.name.startsWith("mcp__t3-code__")) tools[entry.name.slice("mcp__t3-code__".length)] = { description: entry.description ?? "", ...schemaParams(entry.input_schema) };
    }
    if (attachment.type === "prompt_snapshot") guidance = attachment.systemPrompt.filter((block) => block.includes("T3 Code"));
    for (const item of Array.isArray(record.message?.content) ? record.message.content : []) {
      if (item.type === "tool_use" && item.name.startsWith("mcp__t3-code__")) calls.set(item.id, item.name.slice("mcp__t3-code__".length));
      if (item.type === "tool_result" && calls.has(item.tool_use_id) && !item.is_error) {
        const text = Array.isArray(item.content) ? item.content.map((c) => c.text ?? "").join("") : String(item.content ?? "");
        try {
          const tool = tools[calls.get(item.tool_use_id)];
          const result = JSON.parse(text);
          if (tool) tool.result = keyPaths(result);
          if (calls.get(item.tool_use_id) === "orchestrator_capabilities") {
            tool.optionIds = [...new Set(result.providers.flatMap((p) => (p.models ?? []).flatMap((m) => (m.options ?? []).map((o) => o.id))))].sort();
          }
        } catch {}
      }
    }
  }
  return { tools, guidance };
}

async function codexCapture(threadId) {
  const names = new Set();
  const guidance = [];
  for await (const record of records(threadId)) {
    const payload = record.payload ?? {};
    if (payload.type === "message" && payload.role === "developer") {
      for (const c of payload.content ?? []) if (/^<t3_code_/.test(c.text ?? "")) guidance.push(c.text);
    }
    if (payload.type === "additional_tools") {
      for (const ns of payload.tools ?? []) if (ns.name?.startsWith("mcp__t3_code")) for (const t of ns.tools ?? []) names.add(t.name);
    }
    if (payload.type === "custom_tool_call_output" && Array.isArray(payload.output)) {
      for (const { text = "" } of payload.output) for (const m of text.matchAll(/mcp__t3_code(?:_direct)?__([a-z0-9_]+)/g)) names.add(m[1]);
    }
  }
  return { names: [...names].map((n) => n.replace(/^mcp__t3_code(_direct)?__/, "")), guidance };
}

const VOLATILE = [
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g, "<uuid>"],
  [/\/home\/[^\s"'`)]+/g, "<path>"],
];
const normalize = (text) => VOLATILE.reduce((t, [re, to]) => t.replace(re, to), text);

const threads = Object.fromEntries(Object.entries(PROVIDERS).map(([name, p]) => [name, startThread(name, p)]));
const claude = await claudeCapture(threads.claude);
const codex = await codexCapture(threads.codex);
const codexNames = new Set(codex.names);
if (!Object.keys(claude.tools).length) throw new Error(`no T3 tools in the Claude transcript of ${threads.claude}`);
if (!codexNames.size) throw new Error(`no T3 tool names in the Codex transcript of ${threads.codex}; read it with t3_thread_read and rerun`);

const names = [...new Set([...Object.keys(claude.tools), ...codexNames])].sort();
const tools = Object.fromEntries(
  names.map((name) => {
    const { description = "", params = [], values = [], result, optionIds } = claude.tools[name] ?? {};
    const providers = [name in claude.tools && "claude", codexNames.has(name) && "codex"].filter(Boolean);
    return [name, { providers, description, params, values, ...(result ? { result } : {}), ...(optionIds ? { optionIds } : {}) }];
  }),
);

const header = (provider) => `<!-- T3 ${t3Version()}, captured ${today} from a fresh ${provider} thread by scripts/t3-snapshot.mjs -->\n\n`;
mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, "tools.json"), `${JSON.stringify({ t3Version: t3Version(), capturedAt: today, tools }, null, 2)}\n`);
writeFileSync(join(OUT, "guidance.claude.md"), header("Claude") + normalize(claude.guidance.join("\n\n")) + "\n");
writeFileSync(join(OUT, "guidance.codex.md"), header("Codex") + normalize(codex.guidance.join("\n\n")) + "\n");

const only = (provider) => names.filter((n) => tools[n].providers.join() === provider);
console.log(`T3 ${t3Version()}: ${names.length} tools, ${only("claude").length} Claude-only (${only("claude").join(", ") || "-"}), ${only("codex").length} Codex-only (${only("codex").join(", ") || "-"})`);
console.log(`settle: ${threads.claude} ${threads.codex}`);
