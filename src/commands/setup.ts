import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { cancel, confirm, type CANCEL_SYMBOL, intro, isCancel, log, note, outro, select, text } from "@clack/prompts";
import { WATCH_ENTRY } from "../core/allow.ts";
import type { AppInfo } from "../core/github.ts";
import { readOptionFile } from "../core/option-file.ts";
import { hostSecretFiles, parseHost, secretLabel, type Host, type HostSecret } from "../core/host.ts";
import type { HostRef } from "../core/hosts.ts";
import { checkResources, describeResources, installCommand, parseList, parseResources, parseSetupConfig, planHostSetup, requiredTools, RESOURCES_PROBE, type HostFacts, type SetupConfig } from "../core/setup.ts";
import { alias, AliasError, aliasFile, aliasNameProblem, shellOf, withoutAlias } from "./alias.ts";
import { appCreate, githubLogin } from "./app.ts";
import { APP_KEY_PATH, checkAppKey, forward, found, hostSetup, missingSecrets, readApiKey, readAppKey, readClaudeToken, readKeyFile } from "./client.ts";
import { connect, SERVICE, type Connection } from "./host.ts";
import { checkHostName, findHost, HOSTS_PATH, nameToSave, saveHost } from "./hosts.ts";
import { doctor } from "./doctor.ts";
import { clientLogin } from "./login.ts";

export type SetupOptions = { configFile?: string; yes: boolean; host?: string; name?: string; version?: string; fromCheckout: boolean; appKey?: string; ownApp: boolean };

type Cancel = typeof CANCEL_SYMBOL;

type Outcome = "already done" | "done" | "skipped";

type HostState = { host?: Host; missingSecrets: HostSecret[]; release?: string; service: string };

type GitHubApp = { id: number; keyFile?: string };

const results: { step: string; outcome: Outcome; detail: string }[] = [];

function record(step: string, outcome: Outcome, detail: string): void {
  results.push({ step, outcome, detail });
  const line = `${step}: ${outcome} (${detail})`;
  if (outcome === "skipped") log.info(line);
  else log.success(line);
}

async function answer<T>(prompt: Promise<T | Cancel>): Promise<T> {
  const value = await prompt;
  if (isCancel(value)) {
    cancel("Setup stopped. Run autopilot setup again to continue: it keeps what is done.");
    process.exit(1);
  }
  return value;
}

function configOrAsk<T>(options: SetupOptions, value: T | undefined, field: string, prompt: () => Promise<T | Cancel>): Promise<T> {
  if (value !== undefined) return Promise.resolve(value);
  if (options.yes) throw new Error(`--yes: set "${field}" in the setup file`);
  return answer(prompt());
}

function prerequisites(ownApp: boolean): void {
  const tools = requiredTools(ownApp);
  const missing = tools.filter((tool) => !found(tool));
  if (missing.length === 0) return record("Prerequisites", "already done", tools.join(", "));
  for (const tool of missing) log.error(`${tool} is missing. Install it: ${installCommand(tool, process.platform)}`);
  throw new Error(`install ${missing.join(", ")}, then run autopilot setup again`);
}

function githubSignIn(options: SetupOptions): string {
  const signedIn = githubLogin();
  if (signedIn) {
    record("GitHub sign-in", "already done", `gh as ${signedIn}`);
    return signedIn;
  }
  if (options.yes) throw new Error("--yes: gh is not signed in. Run gh auth login first");
  spawnSync("gh", ["auth", "login", "--hostname", "github.com", "--git-protocol", "https", "--web"], { stdio: "inherit" });
  const login = githubLogin();
  if (!login) throw new Error("gh is still not signed in");
  record("GitHub sign-in", "done", `gh as ${login}`);
  return login;
}

function workflowsWanted(options: SetupOptions, config: SetupConfig): Promise<boolean> {
  if (config.workflows !== undefined) return Promise.resolve(config.workflows);
  if (options.yes) return Promise.resolve(true);
  return answer(confirm({ message: "Let the agents change GitHub Actions workflows? A person still reviews each such pull request.", initialValue: true }));
}

async function warnMissingWorkflows(options: SetupOptions, config: SetupConfig, app: AppInfo): Promise<void> {
  if (app.workflows || !(await workflowsWanted(options, config))) return;
  log.warn(
    `The App ${app.slug} cannot change GitHub Actions workflows. To allow it: open ${app.settingsUrl}/permissions, set "Workflows" to "Read and write" and save. Then accept the new permission on the installation page (GitHub sends an email with the link).`,
  );
}

async function githubApp(options: SetupOptions, config: SetupConfig, hostAppId: number | undefined): Promise<GitHubApp> {
  const localKey = config.app_key ?? options.appKey ?? (existsSync(APP_KEY_PATH) ? APP_KEY_PATH : undefined);
  const appExists = localKey !== undefined || hostAppId !== undefined;
  const choice =
    config.app_id !== undefined
      ? "reuse"
      : await configOrAsk(options, undefined, "app_id", () =>
          select({
            message: "GitHub App",
            initialValue: appExists ? "reuse" : "create",
            options: [
              { value: "create", label: "Create a new App", hint: "in the browser, one click" },
              { value: "reuse", label: "Use an App I already have", hint: "its private key goes to the host" },
            ],
          }),
        );
  if (choice === "create") {
    const app = await appCreate({ workflows: await workflowsWanted(options, config) });
    record("GitHub App", "done", `created ${app.slug} (id ${app.id}). Install it on All repositories: ${app.installUrl}`);
    return { id: app.id, keyFile: app.keyLocation };
  }

  const appId = await configOrAsk(options, config.app_id, "app_id", async () => {
    const value = await text({ message: "App ID (on the App's settings page)", initialValue: hostAppId?.toString(), validate: (input) => (/^[1-9]\d*$/.test(input ?? "") ? undefined : "A number") });
    return isCancel(value) ? value : Number(value);
  });
  if (!localKey) {
    record("GitHub App", "already done", `id ${appId}. Host setup asks for its private key if the host has none`);
    return { id: appId };
  }
  const app = await checkAppKey(appId, readKeyFile(localKey), localKey);
  record("GitHub App", "already done", `${app.slug} (id ${appId}), key in ${localKey}`);
  await warnMissingWorkflows(options, config, app);
  return { id: appId, keyFile: localKey };
}
async function chooseHost(options: SetupOptions, config: SetupConfig, requested: HostRef | undefined): Promise<{ host: HostRef; name: string; remote: Connection }> {
  let host = requested;
  if (!host) {
    const value = await configOrAsk(options, undefined, "host", () =>
      text({
        message: "Host: an SSH target such as user@my-host, or local for this machine",
        initialValue: "local",
        validate: (input) => (/^[^-\s]\S*$/.test(input ?? "") ? undefined : "An SSH target or local"),
      }),
    );
    host = findHost(value, undefined);
  }
  if (!host) throw new Error("no host to set up");
  const name = nameToSave(host, options.name ?? config.name);
  const { target } = host;
  const remote = await connect(target);
  const probe = await remote.shell.capture(RESOURCES_PROBE);
  if (probe.code !== 0) throw new Error(`cannot read the resources of ${target} (exit ${probe.code})`);
  const resources = parseResources(probe.stdout);
  const check = checkResources(resources);
  for (const warning of check.warnings) log.warn(warning);
  if (check.errors.length > 0) throw new Error(check.errors.join("; "));
  record("Host", "already done", `${target}: ${remote.layout.os}, ${describeResources(resources)}`);
  return { host, name, remote };
}

async function readHost({ layout, shell }: Connection): Promise<Host | undefined> {
  const hostFile = await shell.capture(`cat ${layout.hostFile} 2>/dev/null`);
  return hostFile.code === 0 ? parseHost(hostFile.stdout, layout.hostFile) : undefined;
}

async function hostState(remote: Connection): Promise<HostState> {
  const { layout, shell } = remote;
  const host = await readHost(remote);
  const missing = host ? await missingSecrets(remote, hostSecretFiles(host.secrets, layout)) : [];
  const release = await shell.capture(`readlink ${layout.current}`);
  const service = await shell.capture(
    layout.os === "linux" ? `systemctl is-active ${SERVICE}` : `launchctl print gui/$(id -u)/${SERVICE} 2>/dev/null | awk '$1 == "state" { print $3; exit }'`,
  );
  return {
    host,
    missingSecrets: missing.map((file) => file.secret),
    release: release.code === 0 ? release.stdout.trim() : undefined,
    service: service.stdout.trim() || "not loaded",
  };
}

function factsOf(state: HostState): HostFacts {
  return { hasHost: state.host !== undefined, missingSecrets: state.missingSecrets, release: state.release, service: state.service };
}

// own: the own App and the gh login. Without it, the host uses the autopilot App.
type HostRequest = { target: string; remote: Connection; own: { app: GitHubApp; login: string } | undefined; claudeToken: (() => Promise<string>) | undefined };

async function setUpHost(options: SetupOptions, config: SetupConfig, { target, remote, own, claudeToken }: HostRequest): Promise<Host> {
  let state = await hostState(remote);
  const plan = planHostSetup(factsOf(state), options);
  if (plan.kind === "refuse") throw new Error(`${target}: ${plan.reason}`);
  if (plan.kind === "ready") {
    record("Host setup", "already done", `${state.release}, service ${state.service}`);
  } else {
    if (plan.problem) {
      if (options.yes) throw new Error(`${target}: ${plan.problem}. With --yes, setup does not reinstall or restart a host. Fix it, or run autopilot setup without --yes`);
      const again = await answer(confirm({ message: `${plan.problem}. Install ${plan.version ?? "this checkout"} again, push the missing secrets and restart the service?` }));
      if (!again) throw new Error(`${target}: ${plan.problem}`);
    }
    const owner =
      state.host || !own
        ? undefined
        : await configOrAsk(options, config.owner ?? (options.yes ? own.login : undefined), "owner", () =>
            text({ message: "GitHub login that may start jobs (the owner)", initialValue: own.login, validate: (input) => (/^[A-Za-z0-9-]+$/.test(input ?? "") ? undefined : "A GitHub login") }),
          );
    const sources = { app_key: () => readAppKey(own?.app.keyFile, !options.yes), claude_token: claudeToken, api_key: (name: string) => readApiKey(name, !options.yes) };
    const pushed = await hostSetup(target, { owner, appId: own?.app.id, version: plan.version, fromCheckout: plan.fromCheckout, apiKeys: [], sources });
    state = await hostState(remote);
    const secrets = pushed.length > 0 ? `, pushed ${pushed.map(secretLabel).join(", ")}` : "";
    record("Host setup", "done", `${state.release}${secrets}`);
  }
  const host = state.host;
  if (!host) throw new Error("the host has no host.json");
  if (own && host.app_id !== own.app.id) log.warn(`host.json on ${target} uses App ${host.app_id ?? "shared"}, not ${own.app.id}. Setup does not change it: edit ${remote.layout.hostFile} if this is wrong.`);
  if (own && !host.owners.includes(own.login)) log.warn(`${own.login} is not in the owners of ${target} (${host.owners.join(", ")}). Edit ${remote.layout.hostFile} to add it.`);
  return host;
}

// The device flow runs on the host: it prints a code and the client opens the GitHub page.
async function githubOnHost(target: string, remote: Connection): Promise<void> {
  const signedIn = await remote.shell.capture(`${remote.sudo}test -s ${remote.layout.stateDir}/github-token`);
  if (signedIn.code === 0) return record("GitHub sign-in", "already done", "the host has a sign-in for the autopilot GitHub App");
  log.step("GitHub: type the code that follows on the page that opens, then install the App on your account.");
  if ((await forward(target, ["github", "login"])) !== 0) throw new Error("the GitHub sign-in did not finish: run autopilot setup again");
  record("GitHub sign-in", "done", "autopilot GitHub App, the host watches your account");
}

async function claudeOnHost(options: SetupOptions, target: string, remote: Connection): Promise<void> {
  const state = await hostState(remote);
  if (!state.missingSecrets.includes("claude_token")) return record("Claude Code", "already done", "the host has a token");
  if (options.yes) throw new Error("--yes: the host has no Claude token. Pass it in CLAUDE_CODE_OAUTH_TOKEN, or run autopilot login");
  log.step("Claude Code: sign in on the page that claude setup-token shows, then paste the token it prints.");
  if ((await clientLogin(target, "claude", undefined)) !== 0) throw new Error("the Claude sign-in did not finish: run autopilot login, or autopilot setup again");
  record("Claude Code", "done", "token saved on the host");
}

async function checkReady(options: SetupOptions, target: string, remote: Connection): Promise<void> {
  const state = await hostState(remote);
  const plan = planHostSetup(factsOf(state), options);
  if (plan.kind !== "ready") throw new Error(`${target} is not ready: ${plan.kind === "refuse" ? plan.reason : (plan.problem ?? `service ${state.service}`)}`);
}

function saveToHosts(host: HostRef, name: string): { isDefault: boolean } {
  const { changed, isDefault } = saveHost(name, host.target);
  record("Hosts file", changed ? "done" : "already done", `${name} (${host.target})${isDefault ? ", the default host" : ""} in ${HOSTS_PATH}`);
  return { isDefault };
}

async function allowEntries(options: SetupOptions, config: SetupConfig, target: string, host: Host, login: string): Promise<void> {
  const entries =
    config.allow ??
    (options.yes
      ? []
      : parseList(
          await answer(
            text({
              message: "Accounts, orgs or owner/repo entries that autopilot may work on (comma-separated, empty for none). An account covers all its repos",
              initialValue: host.allow.length > 0 ? host.allow.join(", ") : login,
              placeholder: login,
              validate: (input) => (parseList(input ?? "").every((entry) => WATCH_ENTRY.test(entry)) ? undefined : "Use owner or owner/repo entries"),
            }),
          ),
        ));
  if (entries.length === 0) return record("Allowlist", "skipped", "no entry to add");
  for (const entry of entries) {
    if (host.allow.includes(entry)) {
      record(`Allow ${entry}`, "already done", `on ${host.name}`);
      continue;
    }
    if ((await forward(target, ["watch", entry])) !== 0) throw new Error(`the host could not watch ${entry}`);
    record(`Allow ${entry}`, "done", `on ${host.name}`);
  }
}

async function shellAlias(options: SetupOptions, config: SetupConfig): Promise<void> {
  let file: string;
  try {
    file = aliasFile(shellOf(process.env.SHELL), process.platform, homedir());
  } catch (error) {
    return record("Alias", "skipped", error instanceof Error ? error.message : String(error));
  }
  const current = existsSync(file) ? readFileSync(file, "utf8") : "";
  if (withoutAlias(current) !== current) return record("Alias", "already done", `in ${file}`);
  const name =
    config.alias ??
    (options.yes ? false : (await answer(text({ message: "Short name for autopilot in your shell (empty for none)", initialValue: "ap", validate: (input) => (input ? aliasNameProblem(input) : undefined) }))) || false);
  if (name === false) return record("Alias", "skipped", "no alias wanted");
  try {
    alias(name, false);
  } catch (error) {
    if (!(error instanceof AliasError)) throw error;
    return record("Alias", "skipped", error.message);
  }
  record("Alias", "done", `${name} in ${file}`);
}

export async function setup(options: SetupOptions): Promise<void> {
  if (options.yes && !options.configFile) throw new Error("--yes needs --config <setup file>");
  const config = options.configFile ? parseSetupConfig(readOptionFile("--config", options.configFile), options.configFile) : {};
  const requested = findHost(config.host ?? options.host, process.env.AUTOPILOT_HOST);
  if (requested) checkHostName(requested, options.name ?? config.name);
  intro("autopilot setup");
  log.info("Each step checks what is in place and does only what is missing.");
  const wantsOwnApp = options.ownApp || config.own_app === true || config.app_id !== undefined;
  prerequisites(wantsOwnApp);
  const { host: chosen, name, remote } = await chooseHost(options, config, requested);
  const { target } = chosen;
  const existing = await readHost(remote);
  const ownApp = wantsOwnApp || existing?.app_id !== undefined;
  if (ownApp && !wantsOwnApp) prerequisites(true);
  let own: HostRequest["own"];
  if (ownApp) {
    const login = githubSignIn(options);
    own = { app: await githubApp(options, config, existing?.app_id), login };
  }
  // A token in the environment, or an own App, goes up with the install. Else the
  // person signs Claude in on the host, so this machine needs no Claude Code.
  const envToken = process.env.CLAUDE_CODE_OAUTH_TOKEN?.trim();
  const claudeToken = envToken ? async () => envToken : ownApp ? () => readClaudeToken(!options.yes) : undefined;
  const host = await setUpHost(options, config, { target, remote, own, claudeToken });
  const saved = saveToHosts(chosen, name);
  if (!ownApp) await githubOnHost(target, remote);
  await claudeOnHost(options, target, remote);
  await checkReady(options, target, remote);
  if (own || config.allow) await allowEntries(options, config, target, host, own?.login ?? "");
  await shellAlias(options, config);
  note(results.map(({ step, outcome }) => `${outcome.padEnd(12)}  ${step}`).join("\n"), "Summary");
  log.step("autopilot doctor");
  await doctor({ hostFile: remote.layout.hostFile, host: () => chosen, repo: undefined });
  outro(
    [
      saved.isDefault ? `Done. autopilot commands act on ${name} by default.` : `Done. To act on ${name}, pass --host ${name}, or make it the default with autopilot hosts default ${name}.`,
      "Next: add the autopilot label to an issue. A repo with no .github/autopilot.json gets a setup pull request first.",
    ].join("\n"),
  );
}
