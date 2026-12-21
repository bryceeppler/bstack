import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PR_WAIT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "skills", "babysit-pr", "scripts", "pr-wait");
const HEAD = "a".repeat(40);
const RUN = "https://github.com/o/r/actions/runs/77";

const fakeGh = `#!${process.execPath}
const args = process.argv.slice(2).join(" ");
const answer = (text) => process.stdout.write(text);
if (args.startsWith("pr view")) answer('{"number":1}');
else if (args.startsWith("pr checks"))
  answer(JSON.stringify([{ name: "check", bucket: "pass", link: "${RUN}/job/88", description: "", startedAt: "2026-12-21T00:00:00Z" }]));
else if (args.includes("rules/branches/main")) answer("check\\n");
else if (args.includes("/protection/")) { process.stderr.write("gh: Not Found (HTTP 404)\\n"); process.exit(1); }
else if (args.includes("actions/runs/77")) answer(process.env.FAKE_RUN_ATTEMPT + "\\n");
else if (args.includes("/compare/")) answer("0\\n");
else if (args.startsWith("api graphql"))
  answer(JSON.stringify({ data: { viewer: { login: "me" }, repository: { pullRequest: {
    url: "https://github.com/o/r/pull/1", state: "OPEN", headRefOid: "${HEAD}", baseRefName: "main",
    mergeStateStatus: "CLEAN", author: { login: "me" }, baseRef: { target: { oid: "${"b".repeat(40)}" } },
    commits: { nodes: [{ commit: { committedDate: "2026-12-21T00:00:00Z" } }] },
    comments: { nodes: [] }, reviews: { nodes: [] }, reviewThreads: { nodes: [] },
  } } } }));
else { process.stderr.write("fake gh has no answer for: " + args + "\\n"); process.exit(1); }
`;

function check(runAttempt) {
  const dir = mkdtempSync(join(tmpdir(), "pr-wait-"));
  writeFileSync(join(dir, "gh"), fakeGh);
  chmodSync(join(dir, "gh"), 0o755);
  const env = { ...process.env, HOME: dir, PATH: `${dir}:${process.env.PATH}`, FAKE_RUN_ATTEMPT: String(runAttempt) };
  return new Promise((done) => {
    const child = spawn("python3", [PR_WAIT, "1", "--repo", "o/r", "--check"], { env });
    let stdout = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.on("close", (status) => done({ status, stdout }));
  });
}

describe("pr-wait --check", { concurrency: true }, () => {
  test("a required check that passed in its run's first attempt is ready", async () => {
    const run = await check(1);
    assert.equal(run.status, 0, run.stdout);
    assert.match(run.stdout, /^#1 ready on aaaaaaa/);
  });

  test("a required check that passed only on a rerun of the head is not green", async () => {
    const run = await check(2);
    assert.equal(run.status, 1, run.stdout);
    assert.equal(
      run.stdout,
      `#1 required check passed only on a rerun of aaaaaaa (attempt 2): check ${RUN}; fix the cause and push a new head\n`,
    );
  });
});
