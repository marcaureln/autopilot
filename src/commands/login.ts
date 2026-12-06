import { spawn, spawnSync } from "node:child_process";
import { closeSync, constants, fchownSync, mkdirSync, openSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { isCancel, select } from "@clack/prompts";
import type { Audit } from "../core/audit.ts";
import type { Agent } from "../core/config.ts";
import { addApiKeys, loadHost, parseHost, type Host } from "../core/host.ts";
import { LOCAL_TARGET } from "../core/hosts.ts";
import { LOCAL_LAYOUT } from "../core/layout.ts";
import { writeHostSecret } from "../core/secrets.ts";
import { authDir } from "../harness/auth-dir.ts";
import { agentImage, harnessName, HARNESSES } from "../harness/harness.ts";
import { forward, hostCommand, readApiKey } from "./client.ts";
import { useServiceDocker } from "./host.ts";
import { readHidden } from "./secrets.ts";
import { restart } from "./watch.ts";

export const LOGIN_USAGE = `usage: autopilot login [${Object.keys(HARNESSES).join(" | ")}] [--api-key <NAME>]`;

function isHarness(value: string): value is Agent["harness"] {
  return Object.hasOwn(HARNESSES, value);
}

export function parseHarness(value: string | undefined): Agent["harness"] {
  const name = value ?? "claude";
  if (!isHarness(name)) throw new Error(LOGIN_USAGE);
  return name;
}

// A login that prints a URL and reads a code needs the person's terminal, through `ssh -t`.
function forwardWithTerminal(target: string, args: string[]): Promise<number> {
  const [program, through]: [string, string[]] = target === LOCAL_TARGET ? ["sh", ["-c"]] : ["ssh", ["-t", target]];
  const child = spawn(program, [...through, hostCommand(args)], { stdio: "inherit" });
  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => resolve(code ?? 1));
  });
}

async function apiKeyName(names: string[], given: string | undefined, interactive: boolean): Promise<string> {
  if (given !== undefined) return given;
  if (!interactive || names.length === 1) return names[0] ?? "";
  const name = await select({ message: "Which provider key?", options: names.map((value) => ({ value, label: value })) });
  if (isCancel(name)) throw new Error("cancelled");
  return name;
}

// On the client: the secret goes to the host on stdin or through the host's own terminal, never as an argument.
export async function clientLogin(target: string, name: Agent["harness"], given: string | undefined): Promise<number> {
  const { login } = HARNESSES[name];
  if (login.kind === "token" || (login.kind === "auth-dir" && given === undefined)) return forwardWithTerminal(target, ["login", name]);
  const interactive = process.stdin.isTTY;
  const key = await apiKeyName(login.names, given, interactive);
  return forward(target, ["login", name, "--api-key", key], await readApiKey(key, interactive));
}

// Root makes the folder, and the service user must own it: the harness in the jobs renews its tokens
// there. The service user owns the state folder and could put a symlink at this path: mkdir does not
// follow it, O_NOFOLLOW refuses it, and the chown goes through the descriptor.
function makeStateFolder(dir: string): void {
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
  }
  const fd = openSync(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    if (process.getuid?.() === 0) {
      const state = statSync(LOCAL_LAYOUT.stateDir);
      fchownSync(fd, state.uid, state.gid);
    }
  } finally {
    closeSync(fd);
  }
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8").trim();
}

function saveApiKeyName(hostFile: string, name: string): Host {
  const text = readFileSync(hostFile, "utf8");
  const updated = addApiKeys(text, [name]);
  if (updated === text) return parseHost(text, hostFile);
  const host = parseHost(updated, "the updated host.json");
  writeFileSync(`${hostFile}.tmp`, updated, { mode: 0o644 });
  renameSync(`${hostFile}.tmp`, hostFile);
  return host;
}

// On the host, through `sudo autopilot` on Linux.
export async function hostLogin(hostFile: string, name: Agent["harness"], apiKey: string | undefined, audit: Audit): Promise<void> {
  const harness = HARNESSES[name];
  const { login } = harness;
  if (login.kind === "api-key" || (login.kind === "auth-dir" && apiKey !== undefined)) {
    if (apiKey === undefined || !login.names.includes(apiKey)) throw new Error(`${name} reads one of ${login.names.join(", ")}: pass it with --api-key`);
    const value = await readStdin();
    if (!value) throw new Error(`no value for ${apiKey}`);
    const host = saveApiKeyName(hostFile, apiKey);
    const reference = host.secrets.api_keys?.[apiKey];
    if (reference === undefined) throw new Error(`host.json has no secrets.api_keys.${apiKey}`);
    writeHostSecret(reference, value);
    audit({ event: "harness.login", harness: name, secret: apiKey, by: process.env.SUDO_USER });
    console.log(`${apiKey} is saved on this host. ${name} gets it in the next job.`);
    return restart(hostFile);
  }
  const host = loadHost(hostFile);
  useServiceDocker(host);
  console.log(`Getting the ${name} image ready. The first time, this takes a few minutes.`);
  const image = await agentImage(harness);
  if (login.kind === "auth-dir") {
    const dir = authDir(harnessName(harness));
    makeStateFolder(dir);
    const result = spawnSync("docker", ["run", "--rm", "-it", "--mount", `type=bind,source=${dir},target=${login.dir}`, image, ...login.command], { stdio: "inherit" });
    if (result.status !== 0) throw new Error(`${login.command.join(" ")} stopped (exit ${result.status ?? "none"})`);
    audit({ event: "harness.login", harness: name, secret: dir, by: process.env.SUDO_USER });
    console.log(`${name} is signed in on this host. It renews its sign-in by itself.`);
    return restart(hostFile);
  }
  const result = spawnSync("docker", ["run", "--rm", "-it", image, ...login.command], { stdio: "inherit" });
  if (result.status !== 0) throw new Error(`${login.command.join(" ")} stopped (exit ${result.status ?? "none"})`);
  const token = (await readHidden("Paste the token that it printed (hidden): ")).trim();
  if (!token) throw new Error("the token is empty");
  writeHostSecret(host.secrets[login.secret], token);
  audit({ event: "harness.login", harness: name, secret: login.secret, by: process.env.SUDO_USER });
  console.log(`The ${name} token is saved on this host.`);
  restart(hostFile);
}
