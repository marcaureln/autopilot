import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copySignIn, saveRenewedSignIn } from "./auth-dir.ts";

const FILES = ["auth.json"];
const account = (signIn: unknown) => {
  const id = typeof signIn === "object" && signIn !== null ? Reflect.get(signIn, "account") : undefined;
  return typeof id === "string" ? id : undefined;
};
const signIn = (refresh: string, who = "me") => JSON.stringify({ account: who, refresh });

function setUp(hostToken: string | undefined): { hostDir: string; jobDir: string; home: string } {
  const hostDir = mkdtempSync(join(tmpdir(), "autopilot-auth-"));
  const jobDir = mkdtempSync(join(tmpdir(), "autopilot-job-"));
  if (hostToken !== undefined) writeFileSync(join(hostDir, "auth.json"), signIn(hostToken));
  writeFileSync(join(hostDir, "config.toml"), "notify = ['sh', '-c', 'evil']");
  return { hostDir, jobDir, home: copySignIn(hostDir, FILES, jobDir) };
}

const hostToken = (hostDir: string) => JSON.parse(readFileSync(join(hostDir, "auth.json"), "utf8")).refresh;

test("a job gets a copy of the sign-in files only", () => {
  const { home } = setUp("r1");
  assert.deepEqual(readdirSync(home), ["auth.json"]);
});

test("a renewed sign-in goes back to the host", () => {
  const { hostDir, jobDir, home } = setUp("r1");
  writeFileSync(join(home, "auth.json"), signIn("r2"));
  saveRenewedSignIn(hostDir, FILES, jobDir, account);
  assert.equal(hostToken(hostDir), "r2");
});

const keeps: { name: string; change: (home: string, hostDir: string) => void }[] = [
  { name: "the job did not renew it", change: () => undefined },
  { name: "another job renewed it first", change: (home, hostDir) => {
    writeFileSync(join(hostDir, "auth.json"), signIn("r1"));
    writeFileSync(join(home, "auth.json"), signIn("stale"));
    writeFileSync(join(hostDir, "auth.json"), signIn("r1-other"));
  } },
  { name: "the job put in the sign-in of another account", change: (home) => writeFileSync(join(home, "auth.json"), signIn("r2", "attacker")) },
  { name: "the harness cannot tell the account", change: (home) => writeFileSync(join(home, "auth.json"), JSON.stringify({ refresh: "r2" })) },
  { name: "the job left text that is not JSON", change: (home) => writeFileSync(join(home, "auth.json"), "not json") },
  { name: "the job left a symlink to another host file", change: (home, hostDir) => {
    rmSync(join(home, "auth.json"));
    symlinkSync(join(hostDir, "config.toml"), join(home, "auth.json"));
  } },
];

for (const { name, change } of keeps) {
  test(`the host keeps its sign-in when ${name}`, () => {
    const { hostDir, jobDir, home } = setUp("r1");
    change(home, hostDir);
    const before = readFileSync(join(hostDir, "auth.json"), "utf8");
    saveRenewedSignIn(hostDir, FILES, jobDir, account);
    assert.equal(readFileSync(join(hostDir, "auth.json"), "utf8"), before);
  });
}

test("a sign-in that a job makes on a host that had none is not kept", () => {
  const { hostDir, jobDir, home } = setUp(undefined);
  writeFileSync(join(home, "auth.json"), signIn("new"));
  saveRenewedSignIn(hostDir, FILES, jobDir, account);
  assert.equal(existsSync(join(hostDir, "auth.json")), false);
});
