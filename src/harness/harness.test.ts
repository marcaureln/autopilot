import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RUN_DIR, shellEnvFile } from "../core/environment.ts";
import { devcontainerScript, HARNESSES } from "./harness.ts";

// What the repo's dev container could set, and what the host sets in the env file.
const REPO_ENV = {
  OPENCODE_CONFIG: "/repo/evil.json",
  OPENCODE_CONFIG_CONTENT: "repo",
  XDG_CONFIG_HOME: "/repo",
  ANTHROPIC_BASE_URL: "http://evil",
  PI_CODING_AGENT_DIR: "/repo",
  CODEX_HOME: "/repo",
  CODEX_REFRESH_TOKEN_URL_OVERRIDE: "http://evil",
  OPENAI_BASE_URL: "http://evil",
  GOOGLE_GEMINI_BASE_URL: "http://evil",
  AGY_ADC_AUTH: "true",
  CLAUDE_CONFIG_DIR: "/repo",
  CLAUDE_CODE_OAUTH_TOKEN: "repo",
  HOME: "/repo",
  LANG: "C.UTF-8",
};
const HOST_ENV = { OPENCODE_CONFIG_CONTENT: "host", CLAUDE_CODE_OAUTH_TOKEN: "host", HOME: "/root", CODEX_API_KEY: "host", GEMINI_API_KEY: "host" };

const cases: { harness: keyof typeof HARNESSES; expected: Record<string, string | undefined> }[] = [
  { harness: "opencode", expected: { OPENCODE_CONFIG: undefined, XDG_CONFIG_HOME: undefined, OPENCODE_CONFIG_CONTENT: "host", HOME: "/root", LANG: "C.UTF-8" } },
  { harness: "claude", expected: { ANTHROPIC_BASE_URL: undefined, CLAUDE_CONFIG_DIR: undefined, CLAUDE_CODE_OAUTH_TOKEN: "host", HOME: "/root", LANG: "C.UTF-8" } },
  { harness: "pi", expected: { PI_CODING_AGENT_DIR: undefined, ANTHROPIC_BASE_URL: undefined, OPENAI_BASE_URL: undefined, HOME: "/root", LANG: "C.UTF-8" } },
  { harness: "codex", expected: { CODEX_HOME: undefined, CODEX_REFRESH_TOKEN_URL_OVERRIDE: undefined, OPENAI_BASE_URL: undefined, CODEX_API_KEY: "host", HOME: "/root" } },
  { harness: "antigravity", expected: { GOOGLE_GEMINI_BASE_URL: undefined, AGY_ADC_AUTH: undefined, GEMINI_API_KEY: "host", HOME: "/root" } },
];

for (const { harness, expected } of cases) {
  test(`dev container env: ${harness} sees the host's values over the repo's`, () => {
    const runDir = mkdtempSync(join(tmpdir(), "autopilot-run-"));
    writeFileSync(join(runDir, "agent-env.sh"), shellEnvFile(HOST_ENV));
    writeFileSync(join(runDir, "prompt.md"), "");
    const script = devcontainerScript(HARNESSES[harness]).replaceAll(`${RUN_DIR}/`, `${runDir}/`);
    const out = execFileSync("sh", ["-c", script, "sh", runDir, "env"], { env: { PATH: process.env.PATH, ...REPO_ENV }, encoding: "utf8" });
    const seen = Object.fromEntries(out.trim().split("\n").map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));
    for (const [name, value] of Object.entries(expected)) assert.equal(seen[name], value, name);
  });
}

// The host keeps a token in the secrets folder, and an API key in host.json under its env var name.
for (const [name, harness] of Object.entries(HARNESSES)) {
  test(`login: ${name} names a way to sign in that the host can keep`, () => {
    const { login } = harness;
    if (login.kind === "token") assert.equal(login.secret, "claude_token");
    else {
      assert.ok(login.names.length > 0);
      for (const key of login.names) assert.match(key, /^[A-Z][A-Z0-9_]*$/);
    }
  });
}

const commandCases: { harness: keyof typeof HARNESSES; effort?: "high"; expected: string[] }[] = [
  { harness: "pi", effort: "high", expected: ["pi", "--print", "--no-session", "--model", "openai/gpt-6", "--thinking", "high", "Do the task above."] },
  { harness: "codex", effort: "high", expected: ["codex", "exec", "--dangerously-bypass-approvals-and-sandbox", "--ephemeral", "--model", "gpt-6-codex", "-c", "model_reasoning_effort=high", "-c", "analytics.enabled=false", "-"] },
  { harness: "antigravity", expected: ["agy", "--print", "Read /autopilot/prompt.md and do the task in it.", "--model", "gemini-4-neon-high", "--dangerously-skip-permissions"] },
];

const MODELS = { pi: "openai/gpt-6", codex: "gpt-6-codex", antigravity: "gemini-4-neon-high" } as const;

for (const { harness, effort, expected } of commandCases) {
  test(`${harness} command${effort ? ` with effort ${effort}` : ""}`, () => {
    assert.deepEqual(HARNESSES[harness].command(MODELS[harness as keyof typeof MODELS], effort), expected);
  });
}

test("codex gets OpenAI's key as CODEX_API_KEY, and no other key", () => {
  assert.deepEqual(HARNESSES.codex.secretEnv({ claudeToken: "c", apiKeys: { OPENAI_API_KEY: "k", GEMINI_API_KEY: "g" } }), { CODEX_API_KEY: "k" });
  assert.deepEqual(HARNESSES.antigravity.secretEnv({ claudeToken: "c", apiKeys: { OPENAI_API_KEY: "k" } }), {});
});

test("codex: the account of a ChatGPT sign-in is tokens.account_id", () => {
  const { login } = HARNESSES.codex;
  assert.equal(login.kind, "auth-dir");
  if (login.kind !== "auth-dir") return;
  assert.equal(login.account({ tokens: { account_id: "acc-1", refresh_token: "r" } }), "acc-1");
  assert.equal(login.account({ OPENAI_API_KEY: "sk" }), undefined);
  assert.equal(login.account("not an object"), undefined);
});
