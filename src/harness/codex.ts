import { copyFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { authDir, copySignIn, hasSignIn } from "./auth-dir.ts";
import type { Harness } from "./types.ts";

const DIR = new URL("../../docker/codex/", import.meta.url).pathname;

// CODEX_HOME: Codex keeps its sign-in, its config.toml and its global AGENTS.md here.
const CODEX_HOME = "/root/.codex";
const SIGN_IN = ["auth.json"];

// auth.json: { "tokens": { "account_id": ..., "access_token": ..., "refresh_token": ... }, ... }
function chatGptAccount(signIn: unknown): string | undefined {
  const tokens = typeof signIn === "object" && signIn !== null ? Reflect.get(signIn, "tokens") : undefined;
  const id = typeof tokens === "object" && tokens !== null ? Reflect.get(tokens, "account_id") : undefined;
  return typeof id === "string" && id !== "" ? id : undefined;
}

// Docs: https://learn.chatgpt.com/docs/noninteractive.md and https://learn.chatgpt.com/docs/auth.md
export const codex: Harness = {
  // Device code login is in beta: the person turns it on in the ChatGPT security settings first.
  login: { kind: "auth-dir", command: ["codex", "login", "--device-auth"], dir: CODEX_HOME, files: SIGN_IN, names: ["OPENAI_API_KEY"], account: chatGptAccount },
  dockerDir: DIR,
  imageFiles: ["Dockerfile", "feature/install.sh"],
  featureId: "autopilot-codex",
  version() {
    const match = /^ARG CODEX_VERSION=(\d+\.\d+\.\d+)$/m.exec(readFileSync(join(DIR, "Dockerfile"), "utf8"));
    if (!match?.[1]) throw new Error("docker/codex/Dockerfile pins no Codex version");
    return match[1];
  },
  // Codex reads ~/.agents/skills, not ~/.claude/skills. CODEX_HOME starts with the sign-in only, so the
  // repo cannot leave a config.toml (MCP servers, notify commands) there for the next job.
  mounts(skillsDir, configDir, jobDir) {
    const home = copySignIn(authDir("codex"), SIGN_IN, jobDir);
    const instructions = configDir && join(configDir, "CLAUDE.md");
    if (instructions && existsSync(instructions)) copyFileSync(instructions, join(home, "AGENTS.md"));
    return [
      { source: home, target: CODEX_HOME, readonly: false },
      { source: skillsDir, target: "/root/.agents/skills", readonly: true },
    ];
  },
  missingCredential: ({ apiKeys }) =>
    apiKeys.OPENAI_API_KEY !== undefined || hasSignIn("codex", SIGN_IN) ? undefined : "Codex needs a ChatGPT sign-in or OPENAI_API_KEY: run autopilot login codex",
  // codex exec reads CODEX_API_KEY, not OPENAI_API_KEY. With a key, the ChatGPT sign-in is not used.
  secretEnv({ apiKeys }) {
    const key = apiKeys.OPENAI_API_KEY;
    const env: Record<string, string> = key === undefined ? {} : { CODEX_API_KEY: key };
    return env;
  },
  env: () => ({ HOME: "/root", CODEX_HOME }),
  // CODEX_HOME, CODEX_REFRESH_TOKEN_URL_OVERRIDE and others move the config or send the tokens elsewhere.
  hostEnvPrefixes: ["CODEX_", "OPENAI_"],
  // `-` reads the prompt from stdin. The container is the sandbox, so Codex runs without its own.
  // Without --trust, codex exec skips the repo's .codex/ config, hooks and MCP servers.
  prompt: "stdin",
  command: (model, effort) => [
    "codex",
    "exec",
    "--dangerously-bypass-approvals-and-sandbox",
    "--ephemeral",
    "--model",
    model,
    ...(effort ? ["-c", `model_reasoning_effort=${effort}`] : []),
    "-c",
    "analytics.enabled=false",
    "-",
  ],
};
