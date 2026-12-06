import { copyFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { authDir, copySignIn, hasSignIn } from "./auth-dir.ts";
import type { Harness } from "./types.ts";

const DIR = new URL("../../docker/pi/", import.meta.url).pathname;

// pi keeps its sign-in, its settings and its global AGENTS.md in this folder.
const AGENT_DIR = "/root/.pi/agent";
const SIGN_IN = ["auth.json"];
const API_KEYS = ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "OPENROUTER_API_KEY", "COPILOT_GITHUB_TOKEN"];

// Docs: https://unpkg.com/@earendil-works/pi-coding-agent@1.8.0/docs/cli.md
export const pi: Harness = {
  // The account in pi's auth.json is not documented, so the host never keeps a renewed sign-in: a
  // subscription sign-in that rotates its refresh token must be done again with autopilot login pi.
  login: { kind: "auth-dir", command: ["pi", "auth", "login", "--no-browser"], dir: AGENT_DIR, files: SIGN_IN, names: API_KEYS, account: () => undefined },
  dockerDir: DIR,
  imageFiles: ["Dockerfile", "feature/install.sh"],
  featureId: "autopilot-pi",
  version() {
    const match = /^ARG PI_VERSION=(\d+\.\d+\.\d+)$/m.exec(readFileSync(join(DIR, "Dockerfile"), "utf8"));
    if (!match?.[1]) throw new Error("docker/pi/Dockerfile pins no pi version");
    return match[1];
  },
  // pi reads ~/.agents/skills, not ~/.claude/skills. The agent folder of the job starts with the sign-in
  // only, so the repo cannot leave an extension or a setting there for the next job.
  mounts(skillsDir, configDir, jobDir) {
    const agentDir = copySignIn(authDir("pi"), SIGN_IN, jobDir);
    const instructions = configDir && join(configDir, "CLAUDE.md");
    if (instructions && existsSync(instructions)) copyFileSync(instructions, join(agentDir, "AGENTS.md"));
    return [
      { source: agentDir, target: AGENT_DIR, readonly: false },
      { source: skillsDir, target: "/root/.agents/skills", readonly: true },
    ];
  },
  missingCredential: ({ apiKeys }) =>
    Object.keys(apiKeys).length > 0 || hasSignIn("pi", SIGN_IN) ? undefined : "pi needs a sign-in or a provider API key: run autopilot login pi",
  secretEnv: ({ apiKeys }) => apiKeys,
  // Without a terminal, pi skips the project's .pi/ settings and extensions: it does not trust the repo.
  env: () => ({ HOME: "/root", PI_SKIP_VERSION_CHECK: "1" }),
  // PI_CODING_AGENT_DIR and the other PI_ variables load config or code from a path or a URL. The
  // provider variables change where a key goes (ANTHROPIC_BASE_URL, OPENAI_BASE_URL, ...).
  hostEnvPrefixes: ["PI_", "ANTHROPIC_", "OPENAI_", "GEMINI_", "GOOGLE_", "AZURE_OPENAI_", "LLAMA_", "OPENROUTER_", "COPILOT_"],
  // Piped stdin goes before the argument.
  prompt: "stdin",
  command: (model, effort) => ["pi", "--print", "--no-session", "--model", model, ...(effort ? ["--thinking", effort] : []), "Do the task above."],
};
