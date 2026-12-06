#!/usr/bin/env node
import { existsSync } from "node:fs";
import { parseArgs, type ParseArgsConfig } from "node:util";
import { unwatch, watch, watched } from "./commands/watch.ts";
import { createLabels } from "./commands/labels.ts";
import { clientVersion, forward, readApiKey, readAppKey, readClaudeToken, selfUpdate, showVersion, type HostSetupOptions } from "./commands/client.ts";
import { doctor } from "./commands/doctor.ts";
import { githubLogin } from "./commands/github-login.ts";
import { clientLogin, hostLogin, LOGIN_USAGE, parseHarness } from "./commands/login.ts";
import { CHECKS_FAILED } from "./core/doctor.ts";
import { doctorHost } from "./commands/doctor-host.ts";
import { init } from "./commands/init.ts";
import { showAudit, showLogs, showStatus, startService, stopService, update } from "./commands/host.ts";
import { findHost, hostsAdd, hostsDefault, hostsRemove, HOSTS_USAGE, listHosts } from "./commands/hosts.ts";
import { run } from "./commands/run.ts";
import { hostSecrets, parseSecretsCommand, sendSecrets } from "./commands/secrets.ts";
import { setup } from "./commands/setup.ts";
import { auditLog, serviceLog } from "./core/audit.ts";
import { runBuilder } from "./core/builder.ts";
import { grypeDbUpdater, runChecks } from "./core/checks.ts";
import { cliDevcontainer } from "./core/devcontainer-cli.ts";
import { hostGitHub } from "./core/github-auth.ts";
import { runOnboarder } from "./core/onboarder.ts";
import { API_KEY_NAME, HOST_FILE, loadHost } from "./core/host.ts";
import type { HostRef } from "./core/hosts.ts";
import { runPlanner } from "./core/planner.ts";
import { detectRepo, type Repo } from "./core/repo.ts";
import { readSecret } from "./core/secrets.ts";

const USAGE = `Usage: autopilot <command> [options]

Commands that run on a host. The client forwards them over SSH to the host of --host, else of
AUTOPILOT_HOST, else to the default host of the hosts file. For the target "local", they run on this machine:
  watch [<owner>[/<repo>]] [--remove]
                              Watch an account, org or repo for issues with the autopilot label. If the App
                              is not installed there, print its install page. --remove stops watching it.
                              With no argument, show what the host watches
  labels                      Create the autopilot labels that the repo of --repo does not have. The host
                              also creates them at the first issue with the autopilot label
  start                       Start the service and show its status
  stop                        Stop the service until the next start or restart of the host
  status                      Show the service, release, watched entries and last logs
  logs [--audit] [--since <time>]
                              Show the service log (default: last 100 lines), or with --audit the audit
                              trail (default: --since 1d)
  github login                Sign the host in to GitHub as you, for the autopilot GitHub App. It prints a
                              code and opens the GitHub page where you type it. The token stays on the host
  update                      Install the latest release from GitHub on this client, then on the host,
                              and restart the service. To install an older release, see install.sh

Commands that run on the client:
  version                     Show the release of this client and of the host. -v and --version show the
                              release of this client only
  setup [--own-app] [--config <file> --yes]
                              Set up a host in one wizard: install it, sign it in to GitHub with the
                              autopilot GitHub App (you type a code on GitHub), sign Claude Code in on the host,
                              and watch your account. With no --host, it uses the default host, else it asks.
                              It saves the host in the hosts file, under --name. Run it again to fix what is
                              missing. --own-app creates or reuses your own GitHub App instead (needs gh).
                              --config gives the answers (schema/setup.schema.json). With --yes, setup asks
                              nothing
  login [<harness>] [--api-key <NAME>]
                              Sign a harness in on the host (default: claude): claude, opencode, pi, codex
                              or antigravity. Claude Code runs claude setup-token on the host, in your
                              terminal, and you paste the token it prints. pi and Codex run their own sign-in
                              on the host. --api-key NAME (such as OPENAI_API_KEY) asks for a provider API key
                              instead; OpenCode and Antigravity need one. The secret goes to the host only
  hosts                       Show the hosts of the hosts file and which one is the default
  hosts add <name> <ssh-target | local> [--owner <login> --app-id <id>] [--app-key <pem file>]
            [--api-key <NAME>]... [--from-checkout]
                              Write host.json if it is missing, install the release of this client (from a
                              checkout: the latest release, or the current commit with --from-checkout),
                              and push each host secret that the host does not have: the App key (--app-key,
                              else the key that setup saved) and the Claude token ($CLAUDE_CODE_OAUTH_TOKEN,
                              else a hidden prompt). --api-key adds a provider key for OpenCode to host.json (NAME is the env var,
                              such as OPENAI_API_KEY) and pushes its value ($NAME, else a hidden prompt).
                              Then save the host in the hosts file. The first host saved
                              becomes the default. A Linux host runs a systemd service. A macOS host runs a
                              launchd agent of the user. The SSH target can be a Host alias of ~/.ssh/config
  hosts rm <name>             Remove a host from the hosts file. It does not uninstall autopilot on the host
  hosts default <name>        Make a host the default host
  init [--skill <source>]... [--notes <file>]
                              Onboard the repo: an agent writes .devcontainer/ (if the repo has none),
                              the check commands and a draft AGENTS.md. Then init checks the dev container,
                              runs the install and each check once, creates the labels and opens a PR.
                              --skill adds a skill (github.com/<owner>/<repo>[//<path>][#<ref>] or a host
                              path) for the agent and for skills.planner and skills.builder. --notes adds
                              your own instructions to the prompt. With a host, also watch the repo there.
                              The agent uses the Claude token in $CLAUDE_CODE_OAUTH_TOKEN, else asks for it
  secrets set <NAME>          Save a secret of the repo on the host (hidden prompt, or stdin). The checks
                              that run a command get it
  secrets set --from-env <file>
                              The same for every key in a .env file
  secrets list                Show the names of the repo's secrets
  secrets rm <NAME>           Remove a secret
  doctor                      Find out why it does not work. It checks this machine, the host and the repo
                              (--repo, else this checkout), and for each problem prints the command that
                              fixes it. It changes nothing. Exit code 1 if a check fails

Options:
  --host <name | ssh-target>
                       Host to act on: a name of the hosts file, an SSH target, or "local" for this machine
                       (default: $AUTOPILOT_HOST, else the default host of the hosts file)
  --name <name>        Name to save the host under, for setup (default: the host part of
                       its SSH target, or the short hostname for "local")
  --config <path>      Host file, on the host (default: ${HOST_FILE}). For setup, the setup file
  --repo <owner>/<repo>  Repo of a repo command (default: the origin remote of this checkout)

The hosts file is ~/.config/autopilot/hosts.json ($XDG_CONFIG_HOME/autopilot/hosts.json). It holds no secret.`;

const HOST_COMMANDS = ["watch", "labels", "start", "stop", "status", "logs", "update", "github"];

// A typo in an option gets one line and the help hint, not a stack trace.
function parseCommandLine<T extends ParseArgsConfig>(config: T): ReturnType<typeof parseArgs<T>> {
  try {
    return parseArgs(config);
  } catch (error) {
    if (!(error instanceof TypeError) || !("code" in error) || !String(error.code).startsWith("ERR_PARSE_ARGS")) throw error;
    console.error(`${error.message.split(". ")[0]}. Run autopilot --help.`);
    process.exit(1);
  }
}

const { values, positionals } = parseCommandLine({
  allowPositionals: true,
  options: {
    host: { type: "string" },
    name: { type: "string" },
    config: { type: "string" },
    once: { type: "boolean", default: false },
    foreground: { type: "boolean", default: false },
    audit: { type: "boolean", default: false },
    since: { type: "string" },
    owner: { type: "string" },
    "app-id": { type: "string" },
    "from-checkout": { type: "boolean", default: false },
    repo: { type: "string" },
    "from-env": { type: "string" },
    "actions-secrets": { type: "string" },
    skill: { type: "string", multiple: true, default: [] },
    notes: { type: "string" },
    remove: { type: "boolean", default: false },
    "app-key": { type: "string" },
    "api-key": { type: "string", multiple: true, default: [] },
    "own-app": { type: "boolean", default: false },
    yes: { type: "boolean", default: false },
    help: { type: "boolean", short: "h", default: false },
    version: { type: "boolean", short: "v", default: false },
  },
});

function selectedHost(): HostRef | undefined {
  return findHost(values.host, process.env.AUTOPILOT_HOST);
}

function hostSetupOptions(): HostSetupOptions {
  const appId = values["app-id"] === undefined ? undefined : Number(values["app-id"]);
  if (appId !== undefined && !Number.isInteger(appId)) throw new Error(`--app-id "${values["app-id"]}" is not a number`);
  for (const name of values["api-key"]) {
    if (!API_KEY_NAME.test(name)) throw new Error(`--api-key "${name}" is not an env var name such as OPENAI_API_KEY`);
  }
  const interactive = process.stdin.isTTY;
  const sources = {
    app_key: () => readAppKey(values["app-key"], interactive),
    claude_token: () => readClaudeToken(interactive),
    api_key: (name: string) => readApiKey(name, interactive),
  };
  return { owner: values.owner, appId, fromCheckout: values["from-checkout"], apiKeys: values["api-key"], sources };
}

function optionalRepo(): Repo | undefined {
  try {
    return targetRepo();
  } catch (error) {
    if (values.repo !== undefined) throw error;
    return undefined;
  }
}

function targetRepo(): Repo {
  if (values.repo === undefined) return detectRepo();
  const [owner, name, ...rest] = values.repo.split("/");
  if (!owner || !name || rest.length > 0) throw new Error(`--repo "${values.repo}" is not <owner>/<repo>`);
  return { owner, name };
}

async function main(): Promise<void> {
  const [command = ""] = positionals;
  const hostFile = values.config ?? HOST_FILE;
  if (values.version) return console.log(`autopilot ${clientVersion()}`);
  // The service runs `start --foreground` on the host itself: never forwarded.
  if (HOST_COMMANDS.includes(command) && !(command === "start" && values.foreground)) {
    const target = selectedHost()?.target;
    if (target) {
      if (command === "update") await selfUpdate();
      const options = [
        // The host has no checkout, so the client names the repo.
        ...(command === "labels" ? ["--repo", `${targetRepo().owner}/${targetRepo().name}`] : []),
        ...(values.since ? ["--since", values.since] : []),
        ...(values.remove ? ["--remove"] : []),
        ...(values.audit ? ["--audit"] : []),
      ];
      process.exitCode = await forward(target, [...positionals, ...options]);
      return;
    }
    if (!existsSync(hostFile)) throw new Error(`no host file at ${hostFile}: add a host with autopilot hosts add <name> <ssh-target | local>, or pass --host`);
  }
  switch (command) {
    case "start": {
      if (!values.foreground) {
        startService();
        showStatus(hostFile);
        break;
      }
      const host = loadHost(hostFile);
      const { github, claimId } = hostGitHub(host, "start: GitHub App key", auditLog);
      const credentials = {
        claudeToken: readSecret(host.secrets.claude_token, "start: token for the agent containers", auditLog),
        apiKeys: Object.fromEntries(Object.entries(host.secrets.api_keys ?? {}).map(([name, reference]) => [name, readSecret(reference, `start: ${name} for the agent containers`, auditLog)])),
      };
      await run(
        {
          github,
          host,
          audit: auditLog,
          claimId: claimId(),
          idle: grypeDbUpdater(host.limits, auditLog),
          plan: (job) => runPlanner(job, { credentials, audit: auditLog }),
          build: (job) => runBuilder({ ...job, credentials, devcontainer: cliDevcontainer, audit: auditLog }),
          check: (job) => runChecks({ ...job, devcontainer: cliDevcontainer, audit: auditLog }),
          onboard: (job) => runOnboarder({ ...job, credentials, devcontainer: cliDevcontainer, audit: auditLog, say: (line) => serviceLog(`${job.repo.owner}/${job.repo.name}: ${line}`) }),
        },
        { once: values.once },
      );
      break;
    }
    case "stop":
      stopService();
      break;
    case "github":
      if (positionals[1] !== "login" || positionals.length > 2) throw new Error("usage: autopilot github login");
      await githubLogin(hostFile, auditLog);
      break;
    case "labels":
      await createLabels(hostFile, targetRepo(), auditLog);
      break;
    case "watch": {
      const entry = positionals[1];
      if (entry === undefined) watched(hostFile);
      else if (values.remove) unwatch(hostFile, entry, auditLog);
      else await watch(hostFile, entry, auditLog);
      break;
    }
    case "status":
      showStatus(hostFile);
      break;
    case "logs":
      if (values.audit) showAudit(values.since);
      else showLogs(values.since);
      break;
    case "update":
      await update(hostFile);
      break;
    case "init": {
      await init({ repo: targetRepo(), host: selectedHost()?.target, skills: values.skill, notesFile: values.notes, claudeToken: () => readClaudeToken(process.stdin.isTTY) });
      break;
    }
    case "login": {
      if (positionals.length > 2) throw new Error(LOGIN_USAGE);
      const harness = parseHarness(positionals[1]);
      const target = selectedHost()?.target;
      if (target) process.exitCode = await clientLogin(target, harness, values["api-key"][0]);
      else if (!existsSync(hostFile)) throw new Error("the harness signs in on a host: add a host with autopilot hosts add, or pass --host");
      else await hostLogin(hostFile, harness, values["api-key"][0], auditLog);
      break;
    }
    case "secrets": {
      const command = parseSecretsCommand(positionals.slice(1), values["from-env"]);
      const target = selectedHost()?.target;
      // `import` is what the client sends: it always runs here, on the host.
      if (target && command.action !== "import") process.exitCode = await sendSecrets(target, command, targetRepo());
      else if (!existsSync(hostFile)) throw new Error("the secrets live on a host: add a host with autopilot hosts add, or pass --host");
      else await hostSecrets(command, targetRepo(), auditLog);
      break;
    }
    case "hosts": {
      const [, action, name, target, ...rest] = positionals;
      if (action === undefined) listHosts();
      else if (action === "add" && name && target && rest.length === 0) await hostsAdd(name, target, hostSetupOptions());
      else if (action === "rm" && name && target === undefined) hostsRemove(name);
      else if (action === "default" && name && target === undefined) hostsDefault(name);
      else throw new Error(HOSTS_USAGE);
      break;
    }
    case "setup":
      await setup({ configFile: values.config, yes: values.yes, host: values.host, name: values.name, fromCheckout: values["from-checkout"], appKey: values["app-key"], ownApp: values["own-app"] });
      break;
    case "version":
      await showVersion(selectedHost());
      break;
    case "doctor":
      process.exitCode = await doctor({ hostFile, host: selectedHost, repo: optionalRepo() });
      break;
    case "doctor-host": {
      const actionsSecrets = values["actions-secrets"] === undefined ? undefined : Number(values["actions-secrets"]);
      if (actionsSecrets !== undefined && !Number.isInteger(actionsSecrets)) throw new Error(`--actions-secrets "${values["actions-secrets"]}" is not a number`);
      process.exitCode = (await doctorHost(hostFile, values.repo === undefined ? undefined : targetRepo(), actionsSecrets)) === 0 ? 0 : CHECKS_FAILED;
      break;
    }
    default:
      console.log(USAGE);
      process.exitCode = values.help ? 0 : 1;
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  // `fetch failed` and similar errors say why only in the cause.
  if (error instanceof Error && error.cause) console.error(String(error.cause).slice(-2000));
  process.exitCode = 1;
});
