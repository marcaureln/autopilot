import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PROMPT_FILE } from "../core/environment.ts";
import type { Harness } from "./types.ts";

const DIR = new URL("../../docker/antigravity/", import.meta.url).pathname;

// Experimental. In print mode with no terminal, agy can hang, or exit 0 with no answer
// (github.com/google-antigravity/antigravity-cli issues 318 and 902). autopilot stays safe: its own
// timeout stops a hang, and a run that writes no result file stops the job.
// Docs: https://antigravity.google/docs/cli/headless/
export const antigravity: Harness = {
  // Google does not allow its account sign-in inside other tools, and a container has no keyring.
  login: { kind: "api-key", names: ["GEMINI_API_KEY"] },
  dockerDir: DIR,
  imageFiles: ["Dockerfile", "settings.json", "feature/install.sh"],
  featureId: "autopilot-antigravity",
  version() {
    const match = /^ARG AGY_VERSION=(\d+\.\d+\.\d+)$/m.exec(readFileSync(join(DIR, "Dockerfile"), "utf8"));
    if (!match?.[1]) throw new Error("docker/antigravity/Dockerfile pins no Antigravity CLI version");
    return match[1];
  },
  // "modelProvider": "gemini" makes agy use GEMINI_API_KEY with no account sign-in.
  managedConfig: { source: join(DIR, "settings.json"), target: "/root/.gemini/antigravity-cli/settings.json", readonly: true },
  mounts: (skillsDir) => [{ source: skillsDir, target: "/root/.gemini/skills", readonly: true }],
  missingCredential: ({ apiKeys }) => (apiKeys.GEMINI_API_KEY === undefined ? "Antigravity needs GEMINI_API_KEY: run autopilot login antigravity" : undefined),
  secretEnv({ apiKeys }) {
    const key = apiKeys.GEMINI_API_KEY;
    const env: Record<string, string> = key === undefined ? {} : { GEMINI_API_KEY: key };
    return env;
  },
  env: () => ({ HOME: "/root", AGY_CLI_DISABLE_AUTO_UPDATE: "true" }),
  // AGY_ADC_AUTH switches the sign-in, and GOOGLE_GEMINI_BASE_URL sends the key to another server.
  hostEnvPrefixes: ["AGY_", "GEMINI_", "GOOGLE_"],
  // agy takes the prompt as an argument only. A short one that names the file keeps it out of the process list.
  prompt: "file",
  command: (model, effort) => ["agy", "--print", `Read ${PROMPT_FILE} and do the task in it.`, "--model", model, ...(effort ? ["--effort", effort] : []), "--dangerously-skip-permissions"],
};
