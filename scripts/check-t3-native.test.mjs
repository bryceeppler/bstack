import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function check(skillLine, editSnapshot = () => {}) {
  const dir = mkdtempSync(join(tmpdir(), "check-t3-native-"));
  cpSync(join(ROOT, "scripts"), join(dir, "scripts"), { recursive: true });
  cpSync(join(ROOT, "t3", "snapshot"), join(dir, "t3", "snapshot"), { recursive: true });
  editSnapshot(join(dir, "t3", "snapshot"));
  writeFileSync(join(dir, "T3-NATIVE.md"), "# T3-native contract\n");
  mkdirSync(join(dir, "skills", "probe"), { recursive: true });
  writeFileSync(join(dir, "skills", "probe", "SKILL.md"), `---\nname: probe\ndescription: A test skill.\n---\n\n${skillLine}\n`);
  return spawnSync("node", [join(dir, "scripts", "check-t3-native.mjs")], { encoding: "utf8" });
}

test("a tool T3 offers, named with its real parameters, passes", () => {
  const run = check('Call `t3_thread_read` with `view: "activity"` and `afterPosition: -1`, then follow `nextPosition` until `hasMore` is false.');
  assert.equal(run.status, 0, run.stdout);
});

test("a tool missing from the snapshot fails", () => {
  const run = check("Answer it with `t3_pending_request_respond`.");
  assert.equal(run.status, 1);
  assert.match(run.stdout, /\[t3-tool\] `t3_pending_request_respond`/);
});

test("a parameter missing from the snapshot fails on a line that names a tool", () => {
  const run = check("Call `t3_thread_read` with `pageCursor` set to the last page.");
  assert.equal(run.status, 1);
  assert.match(run.stdout, /\[t3-param\] `pageCursor`/);
});

test("a snapshot that loses a guidance line skills rely on fails", () => {
  const run = check("A plain line.", (snapshot) => {
    const file = join(snapshot, "guidance.codex.md");
    writeFileSync(file, readFileSync(file, "utf8").replace("Delegated children never watch", "Delegated children may watch"));
  });
  assert.equal(run.status, 1);
  assert.match(run.stdout, /guidance\.codex\.md \[t3-guidance\]/);
});

test("reading a transcript by nextPosition without starting from afterPosition fails", () => {
  const run = check('Read it with `t3_thread_read` (`view: "activity"`), following `nextPosition` until `hasMore` is false.');
  assert.equal(run.status, 1);
  assert.match(run.stdout, /\[thread-read-order\]/);
});

const editTools = (edit) => (snapshot) => {
  const file = join(snapshot, "tools.json");
  const data = JSON.parse(readFileSync(file, "utf8"));
  edit(data.tools);
  writeFileSync(file, JSON.stringify(data));
};

test("a tool removed from the snapshot fails even while T3's guidance still names it", () => {
  const run = check("Call `watch_pull_request` on the PR once.", editTools((tools) => delete tools.watch_pull_request));
  assert.equal(run.status, 1);
  assert.match(run.stdout, /\[t3-tool\] `watch_pull_request`/);
});

test("a parameter removed from a tool fails even while its description still names it", () => {
  const run = check(
    "Read it with `t3_thread_read` from `afterPosition: -1`.",
    editTools((tools) => (tools.t3_thread_read.params = tools.t3_thread_read.params.filter((p) => p !== "afterPosition"))),
  );
  assert.equal(run.status, 1);
  assert.match(run.stdout, /\[t3-param\] `afterPosition`/);
});

test("a parameter removed from every schema fails even while another tool takes the word as a value", () => {
  const run = check(
    "On Claude Code, call `t3_background_wait` with `waiting: true`.",
    editTools((tools) => (tools.t3_background_wait.params = tools.t3_background_wait.params.filter((p) => p !== "waiting"))),
  );
  assert.equal(run.status, 1);
  assert.match(run.stdout, /\[t3-param\] `waiting`/);
});

test("an enum value T3 offers passes when a line names it in backticks", () => {
  const run = check("Open the page with `preview_navigate` and wait until `domContentLoaded`.");
  assert.equal(run.status, 0, run.stdout);
});

test("a dotted field the snapshot lacks fails even when its last part is an enum value", () => {
  const run = check("Read `result.domContentLoaded` from `preview_navigate`.");
  assert.equal(run.status, 1);
  assert.match(run.stdout, /\[t3-param\] `domContentLoaded`/);
});
