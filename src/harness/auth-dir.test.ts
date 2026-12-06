import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copySignIn } from "./auth-dir.ts";

test("a job gets a copy of the sign-in files only, and its changes do not reach the host", () => {
  const hostDir = mkdtempSync(join(tmpdir(), "autopilot-auth-"));
  const jobDir = mkdtempSync(join(tmpdir(), "autopilot-job-"));
  writeFileSync(join(hostDir, "auth.json"), "signed in");
  writeFileSync(join(hostDir, "config.toml"), "notify = ['sh', '-c', 'evil']");
  const home = copySignIn(hostDir, ["auth.json"], jobDir);
  assert.deepEqual(readdirSync(home), ["auth.json"]);
  writeFileSync(join(home, "auth.json"), "another account");
  assert.equal(readFileSync(join(hostDir, "auth.json"), "utf8"), "signed in");
});

test("a host with no sign-in gives the job an empty folder", () => {
  const home = copySignIn(mkdtempSync(join(tmpdir(), "autopilot-auth-")), ["auth.json"], mkdtempSync(join(tmpdir(), "autopilot-job-")));
  assert.deepEqual(readdirSync(home), []);
});
