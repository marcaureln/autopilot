import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { confirm, isCancel, log, password, text } from "@clack/prompts";
import type { Audit } from "../core/audit.ts";
import { CONFIG_DIR } from "../core/config-dir.ts";
import { createGitHub, type AppInfo } from "../core/github.ts";
import { addApiKeys, API_KEY_PREFIX, hostSecretFiles, parseHost, secretLabel, type Host, type HostSecret, type HostSecretFile } from "../core/host.ts";
import { LOCAL_TARGET, RUN_HERE, type HostRef } from "../core/hosts.ts";
import { RELEASE_TAG, releaseId } from "../core/setup.ts";
import { connect, installRelease, latestRelease, must, reach, SERVICE, type Release, type Connection } from "./host.ts";
import { step } from "../core/style.ts";

const CLI_ROOT = new URL("../../", import.meta.url).pathname;

// install.sh puts each release in a folder named after its tag. A checkout has no tag.
export function clientRelease(): string | undefined {
  const name = basename(realpathSync(CLI_ROOT));
  return RELEASE_TAG.test(name) ? name : undefined;
}

export function clientVersion(): string {
  const tag = clientRelease();
  if (tag) return tag;
  const commit = spawnSync("git", ["-C", CLI_ROOT, "rev-parse", "--short", "HEAD"], { encoding: "utf8" }).stdout.trim();
  return `checkout ${commit || CLI_ROOT}`;
}

export async function showVersion(host: HostRef | undefined): Promise<void> {
  console.log(`autopilot ${clientVersion()}`);
  if (!host) return;
  const remote = await reach(host.target);
  const { code, stdout } = await remote.shell.capture(`readlink ${remote.layout.current}`);
  const release = code === 0 ? releaseId(stdout.trim()) : "no release installed";
  console.log(`host ${host.savedName ?? host.target}: ${RELEASE_TAG.test(release) ? release : `checkout ${release}`}`);
}
const HOST_SCHEMA = "https://raw.githubusercontent.com/marcaureln/autopilot/main/schema/host.schema.json";
const APP_KEY_SECRET = "file:app-key.pem";
const CLAUDE_TOKEN_SECRET = "file:claude-token";
export const APP_KEY_PATH = join(CONFIG_DIR, "app-key.pem");

export function shellQuote(arg: string): string {
  return `'${arg.replaceAll("'", `'\\''`)}'`;
}

// Forwarded output can carry text from GitHub or from agents, so the client opens only the pages that
// `watch` and `github login` print.
const PAGES = new Map([
  ["watch", /^open: (https:\/\/github\.com\/apps\/[a-z0-9-]+\/installations\/new\/permissions\?target_id=\d+)$/],
  ["github", /^open: (https:\/\/github\.com\/login\/device|https:\/\/github\.com\/apps\/[a-z0-9-]+\/installations\/new)$/],
]);

export function urlToOpen(command: string, line: string): string | undefined {
  return PAGES.get(command)?.exec(line)?.[1];
}

export function openInBrowser(url: string): void {
  execFile(process.platform === "darwin" ? "open" : "xdg-open", [url], () => {});
}

// The client does not know the OS of the host. Host setup puts the command in these places.
// The host writes to a pipe, so it drops the colors unless the client asks for them. sudo resets the
// environment, so the variable goes through env.
export function hostCommand(args: string[], color = false): string {
  const quoted = [`--host=${RUN_HERE}`, ...args].map(shellQuote).join(" ");
  const env = color ? "env FORCE_COLOR=1 " : "";
  return `case $(uname -s) in Darwin) exec ${env}"$HOME/.autopilot/bin/autopilot" ${quoted} ;; *) exec sudo ${env}autopilot ${quoted} ;; esac`;
}

// `input` goes to the host command on stdin, so a secret value never becomes an argument.
export function forward(target: string, args: string[], input?: string): Promise<number> {
  const [program, through]: [string, string[]] = target === LOCAL_TARGET ? ["sh", ["-c"]] : ["ssh", [target]];
  const command = [...through, hostCommand(args, process.stdout.isTTY && !process.env.NO_COLOR)];
  const child = input === undefined ? spawn(program, command, { stdio: ["inherit", "pipe", "inherit"] }) : spawn(program, command, { stdio: ["pipe", "pipe", "inherit"] });
  // If the host command exits before it reads stdin, the exit code reports it: the EPIPE adds nothing.
  child.stdin?.on("error", () => undefined);
  if (input !== undefined) child.stdin?.end(input);
  createInterface({ input: child.stdout }).on("line", (line) => {
    console.log(line);
    const url = urlToOpen(args[0] ?? "", line);
    if (url) openInBrowser(url);
  });
  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => resolve(code ?? 1));
  });
}

function writeHostFile(remote: Connection, path: string, mode: "600" | "644"): string {
  return `${remote.sudo}sh -c 'set -e; install -d -m 755 ${dirname(path)}; umask 077; cat > ${path}.tmp; chmod ${mode} ${path}.tmp; mv ${path}.tmp ${path}'`;
}

export function found(tool: string): boolean {
  return spawnSync("sh", ["-c", `command -v ${tool}`], { stdio: "ignore" }).status === 0;
}

export const noAudit: Audit = () => {};

export async function checkAppKey(appId: number, privateKey: string, where: string): Promise<AppInfo> {
  return createGitHub({ appId, privateKey }, noAudit)
    .app()
    .catch((error: unknown) => {
      throw new Error(`the key in ${where} does not open App ${appId}: ${error instanceof Error ? error.message : String(error)}`);
    });
}

export function readKeyFile(path: string): string {
  if (!existsSync(path)) throw new Error(`no App key file at ${path}`);
  return readFileSync(path, "utf8");
}

export async function readAppKey(path: string | undefined, interactive: boolean): Promise<string> {
  let file = path ?? (existsSync(APP_KEY_PATH) ? APP_KEY_PATH : undefined);
  if (!file) {
    if (!interactive) throw new Error(`no GitHub App key: pass --app-key <pem file> (the app_key field of the setup file) with the private key of the App, or create the App with autopilot setup`);
    const answer = await text({ message: "Path of the App's private key file (.pem)", validate: (input) => (existsSync(input ?? "") ? undefined : "No file at this path") });
    if (isCancel(answer)) throw new Error("cancelled");
    file = answer;
  }
  return readKeyFile(file);
}

export async function readClaudeToken(interactive: boolean): Promise<string> {
  const fromEnv = process.env.CLAUDE_CODE_OAUTH_TOKEN?.trim();
  if (fromEnv) return fromEnv;
  if (!interactive) throw new Error("no Claude token: run claude setup-token on any machine with Claude Code, and pass its token in CLAUDE_CODE_OAUTH_TOKEN");
  const run = found("claude") && (await confirm({ message: "Run claude setup-token now? It signs in to Claude in the browser and prints a token." }));
  if (isCancel(run)) throw new Error("cancelled");
  if (run) spawnSync("claude", ["setup-token"], { stdio: "inherit" });
  else log.info("Run claude setup-token on any machine with Claude Code. It signs in to Claude in the browser and prints a token.");
  const token = await password({ message: "Paste the Claude token (hidden)", validate: (input) => (input?.trim() ? undefined : "The token is empty") });
  if (isCancel(token)) throw new Error("cancelled");
  return token.trim();
}

export async function readApiKey(name: string, interactive: boolean): Promise<string> {
  const fromEnv = process.env[name]?.trim();
  if (fromEnv) return fromEnv;
  if (!interactive) throw new Error(`no value for API key ${name}: pass it in the env var ${name}`);
  const key = await password({ message: `Paste the value of ${name} (hidden)`, validate: (input) => (input?.trim() ? undefined : "The key is empty") });
  if (isCancel(key)) throw new Error("cancelled");
  return key.trim();
}

// No claude_token: the person signs Claude in on the host after the install, with autopilot login.
type SecretSources = { app_key: () => Promise<string>; claude_token?: () => Promise<string>; api_key: (name: string) => Promise<string> };

// The service user reads the host secrets through the group of the secrets folder, as it reads the repo files.
export function writeSecretFile(remote: Pick<Connection, "layout" | "sudo">, path: string): string {
  const access = remote.layout.os === "linux" ? `chgrp autopilot ${path}.tmp; chmod 640` : "chmod 600";
  return `${remote.sudo}sh -c 'set -e; umask 077; cat > ${path}.tmp; ${access} ${path}.tmp; mv ${path}.tmp ${path}'`;
}

export async function missingSecrets(remote: Connection, files: HostSecretFile[]): Promise<HostSecretFile[]> {
  const missing: HostSecretFile[] = [];
  for (const file of files) {
    if ((await remote.shell.capture(`${remote.sudo}test -s ${file.path}`)).code !== 0) missing.push(file);
  }
  return missing;
}

// Without an App id, the host uses the autopilot App, and autopilot github login adds the owner.
function initialHostFile({ name, owner, appId }: { name: string; owner: string | undefined; appId: number | undefined }): Host {
  return {
    $schema: HOST_SCHEMA,
    name,
    ...(appId === undefined ? { secrets: { claude_token: CLAUDE_TOKEN_SECRET } } : { app_id: appId, secrets: { app_key: APP_KEY_SECRET, claude_token: CLAUDE_TOKEN_SECRET } }),
    owners: owner === undefined ? [] : [owner],
    allow: [],
    docker: "rootless",
    poll_interval_seconds: 60,
    concurrency: 1,
    limits: { memory: "6g", cpus: 2, pids: 1024 },
  };
}

function checkoutRelease(): Release {
  if (execFileSync("git", ["status", "--porcelain"], { cwd: CLI_ROOT, encoding: "utf8" }).trim()) {
    console.warn("warning: uncommitted changes are not deployed, only HEAD is");
  }
  return {
    kind: "checkout",
    commit: execFileSync("git", ["rev-parse", "--short=12", "HEAD"], { cwd: CLI_ROOT, encoding: "utf8" }).trim(),
    archive: () => execFileSync("git", ["archive", "--format=tar", "HEAD"], { cwd: CLI_ROOT, maxBuffer: 256 * 1024 * 1024 }),
  };
}

// An exit code the shell script uses for "no such file", so that other failures stay visible.
const NOT_FOUND = 3;

async function hostFile(remote: Connection, options: { owner?: string; appId?: number; apiKeys: string[] }): Promise<Host> {
  const path = remote.layout.hostFile;
  const { code, stdout } = await remote.shell.capture(`${remote.sudo}sh -c 'test -e ${path} || exit ${NOT_FOUND}; cat ${path}'`);
  if (code === 0) {
    const host = parseHost(stdout, path);
    const text = addApiKeys(stdout, options.apiKeys);
    if (text === stdout) return host;
    const updated = parseHost(text, "the updated host.json");
    step(`host.json (adds ${options.apiKeys.join(", ")})`);
    await must(remote.shell, "host.json", writeHostFile(remote, path, "644"), Buffer.from(text));
    return updated;
  }
  if (code !== NOT_FOUND) throw new Error(`autopilot could not read ${path} on the host (exit ${code}). See the message above.`);
  if (options.appId !== undefined && !options.owner) throw new Error("the host has no host.json yet: pass --owner <login> with --app-id <id>");
  const text = addApiKeys(JSON.stringify(initialHostFile({ name: remote.name, owner: options.owner, appId: options.appId }), null, 2) + "\n", options.apiKeys);
  const host = parseHost(text, "the new host.json");
  step(`host.json (new, host name ${host.name})`);
  await must(remote.shell, "host.json", writeHostFile(remote, path, "644"), Buffer.from(text));
  return host;
}

export type HostSetupOptions = { owner?: string; appId?: number; version?: string; fromCheckout: boolean; apiKeys: string[]; sources: SecretSources };

export async function hostSetup(target: string, options: HostSetupOptions): Promise<HostSecret[]> {
  const release: Release = options.fromCheckout ? checkoutRelease() : { kind: "github", tag: options.version ?? clientRelease() ?? (await latestRelease()) };
  const remote = await connect(target);
  const host = await hostFile(remote, options);
  const files = hostSecretFiles(host.secrets, remote.layout);
  const missing = await missingSecrets(remote, files);
  for (const file of files) if (!missing.includes(file)) step(`${secretLabel(file.secret)}: already on the host`);

  // The values come before the install, so the questions do not wait for it.
  const values: { file: HostSecretFile; value: string }[] = [];
  for (const file of missing) {
    const { secret } = file;
    const source = secret === "app_key" ? options.sources.app_key : secret === "claude_token" ? options.sources.claude_token : () => options.sources.api_key(secret.slice(API_KEY_PREFIX.length));
    if (!source) {
      step(`${secretLabel(secret)}: after the install, with autopilot login`);
      continue;
    }
    const value = await source();
    if (secret === "app_key" && host.app_id !== undefined) await checkAppKey(host.app_id, value, "the App key file");
    values.push({ file, value });
  }

  await installRelease(remote, release, host.docker);

  // setup.sh makes the secrets folder and its group, so the files come after it.
  for (const { file, value } of values) {
    step(`${secretLabel(file.secret)}`);
    await must(remote.shell, secretLabel(file.secret), writeSecretFile(remote, file.path), Buffer.from(value));
  }
  if (values.length > 0) {
    // The service read its secrets when setup.sh started it, before these files existed.
    const restart = remote.layout.os === "linux" ? `${remote.sudo}systemctl restart ${SERVICE}` : `launchctl kickstart -k gui/$(id -u)/${SERVICE}`;
    await must(remote.shell, "restart", restart);
  }
  return missing.map((file) => file.secret);
}

export async function selfUpdate(): Promise<void> {
  if (existsSync(join(CLI_ROOT, ".git"))) return console.log(`note: this client runs from the checkout ${CLI_ROOT}: update it with git pull`);
  const tag = await latestRelease();
  const result = spawnSync("sh", [join(CLI_ROOT, "install.sh"), tag], { stdio: "inherit" });
  if (result.status !== 0) throw new Error(`install.sh ${tag} failed (exit ${result.status})`);
}
