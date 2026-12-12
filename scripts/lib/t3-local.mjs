import { existsSync, readdirSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { basename, join } from "node:path";

export const CLAUDE_ROOT = join(homedir(), ".claude", "projects");
export const CODEX_ROOT = join(homedir(), ".codex", "sessions");
export const CODEX_ARCHIVE = join(homedir(), ".codex", "archived_sessions");
const PROVIDER_LOGS = join(homedir(), ".t3", "userdata", "logs", "provider");

export const t3Version = () => JSON.parse(readFileSync(join(homedir(), ".t3", "runtime", "service-state.json"), "utf8")).activeVersion;

function providerLogs(threadId) {
  const exact = `events.${threadId}.log`;
  const prefix = `events.${threadId.toLowerCase().replace(/[^a-z0-9-]+/g, "-").slice(0, 50)}`;
  return readdirSync(PROVIDER_LOGS)
    .filter((f) => f === exact || f.startsWith(prefix))
    .map((f) => join(PROVIDER_LOGS, f));
}

function filesNamed(root, glob) {
  try {
    return execFileSync("rg", ["--files", "--glob", glob, root], { encoding: "utf8" }).split("\n").filter(Boolean);
  } catch (error) {
    if (error.status === 1) return [];
    throw error;
  }
}

export function transcriptsForThread(threadId) {
  const found = new Set();
  for (const log of providerLogs(threadId)) {
    const text = readFileSync(log, "utf8");
    for (const m of text.matchAll(/"type":"query\.open"[^\n]*?"sessionId":"([0-9a-f-]{36})"/g)) {
      for (const file of filesNamed(CLAUDE_ROOT, `${m[1]}.jsonl`)) found.add(file);
    }
    for (const m of text.matchAll(/"path":"([^"]*\/rollout-[^"]*\.jsonl)"/g)) {
      const file = [m[1], join(CODEX_ARCHIVE, basename(m[1]))].find((f) => existsSync(f));
      if (file) found.add(file);
    }
  }
  if (!found.size) throw new Error(`no transcript found for T3 thread ${threadId}`);
  return [...found];
}
