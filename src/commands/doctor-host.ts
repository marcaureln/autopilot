import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseWatchEntry } from "../core/allow.ts";
import { GRYPE_DB_VOLUME, GRYPE_IMAGE } from "../core/checks.ts";
import { CONFIG_PATH, parseConfig, type Config } from "../core/config.ts";
import { cliDevcontainer } from "../core/devcontainer-cli.ts";
import { checkCommandsVerdict, ciJobsVerdict, diskVerdict, fail, grypeDbVerdict, labelsVerdict, memoryVerdict, ok, quotaVerdict, runDoctor, section, skipped, warn, workflowJobNames, workflowSecretsVerdict, type Check, type Verdict } from "../core/doctor.ts";
import { EnvironmentRefused, inspectEnvironment } from "../core/environment.ts";
import type { GitHub } from "../core/github.ts";
import { hostGitHub } from "../core/github-auth.ts";
import { hostSecretFiles, loadHost, secretLabel, type Host } from "../core/host.ts";
import { LOCAL_LAYOUT } from "../core/layout.ts";
import type { Repo } from "../core/repo.ts";
import { parseResources, RESOURCES_PROBE } from "../core/setup.ts";
import { shallowClone } from "../core/workspace.ts";
import { noAudit } from "./client.ts";
import { auditLines, serviceState, useServiceDocker } from "./host.ts";

type State = { host?: Host; github?: GitHub; installation?: number };

function dockerFix(host: Host): string {
  if (LOCAL_LAYOUT.os === "darwin") return "start Docker Desktop, or run colima start";
  return host.docker === "rootless" ? "sudo -u autopilot env XDG_RUNTIME_DIR=/run/user/$(id -u autopilot) systemctl --user start docker" : "sudo systemctl start docker";
}

function dockerAnswers(args: string[]): { ok: boolean; output: string } {
  const result = spawnSync("docker", args, { encoding: "utf8" });
  return { ok: result.status === 0, output: (result.stdout + result.stderr).trim().split("\n")[0] ?? "" };
}

const probeResources = () => parseResources(execFileSync("sh", ["-c", RESOURCES_PROBE], { encoding: "utf8" }));

function hostChecks(hostFile: string, state: State): Check[] {
  const withHost = (run: (host: Host) => Promise<Verdict>) => async (): Promise<Verdict> => (state.host ? run(state.host) : skipped("no valid host file"));
  const withApp = (run: (host: Host, github: GitHub) => Promise<Verdict>) => async (): Promise<Verdict> => (state.host && state.github ? run(state.host, state.github) : skipped("no working GitHub sign-in"));

  const checks: Check[] = [
    {
      name: `host file ${hostFile}`,
      run: async () => {
        try {
          state.host = loadHost(hostFile);
          return ok(state.host.name);
        } catch (error) {
          return fail(error instanceof Error ? error.message : String(error), `edit ${hostFile} to match schema/host.schema.json, then run autopilot start`);
        }
      },
    },
    {
      name: "service",
      run: async () => {
        const current = serviceState() || "not installed";
        return ["active", "running"].includes(current) ? ok(current) : fail(`the service is ${current}`, "autopilot start, then read autopilot logs if it stops again");
      },
    },
    {
      name: "docker",
      run: withHost(async (host) => {
        useServiceDocker(host);
        const version = dockerAnswers(["version", "--format", "{{.Server.Version}}"]);
        return version.ok ? ok(version.output) : fail(`docker does not answer: ${version.output}`, dockerFix(host));
      }),
    },
    {
      name: "docker compose",
      run: withHost(async () => {
        const version = dockerAnswers(["compose", "version", "--short"]);
        const install = LOCAL_LAYOUT.os === "darwin" ? "brew install docker-compose" : "sudo apt-get install -y docker-compose-plugin";
        return version.ok ? ok(version.output) : fail(`the Compose plugin does not answer: ${version.output}`, install);
      }),
    },
    { name: "memory", run: withHost(async (host) => memoryVerdict(probeResources().memoryBytes, host.limits.memory, host.concurrency, hostFile)) },
    { name: "disk", run: async () => diskVerdict(probeResources().diskBytes) },
    {
      name: "host secrets",
      run: withHost(async (host) => {
        const files = hostSecretFiles(host.secrets, LOCAL_LAYOUT);
        const stored = (path: string) => existsSync(path) && statSync(path).size > 0;
        const labels = (list: typeof files) => list.map((file) => secretLabel(file.secret)).join(", ");
        const missing = files.filter((file) => !stored(file.path));
        if (missing.length === 0) return ok(`present: ${labels(files)}`);
        return fail(`missing on the host: ${labels(missing)}`, `autopilot hosts add ${host.name} <ssh-target>, which pushes what the host lacks`);
      }),
    },
    {
      name: "GitHub sign-in",
      run: withHost(async (host) => {
        try {
          const { github } = hostGitHub(host, "doctor: check the GitHub sign-in", noAudit);
          const { slug } = await github.app();
          const actor = await github.appLogin();
          state.github = github;
          return ok(`App ${slug}, acts as ${actor}`);
        } catch (error) {
          const fix = host.app_id === undefined ? "autopilot github login" : `autopilot hosts add ${host.name} <ssh-target> --app-key <pem file>`;
          return fail(error instanceof Error ? error.message : String(error), fix);
        }
      }),
    },
    {
      name: "watched entries",
      run: withApp(async (host, github) => {
        if (host.allow.length === 0) return warn("the host watches nothing", "autopilot watch <owner>");
        const missing: string[] = [];
        for (const entry of host.allow) {
          const installation = await github.findInstallation(parseWatchEntry(entry));
          if (installation === undefined) missing.push(entry);
          else state.installation ??= installation;
        }
        if (missing.length === 0) return ok(host.allow.join(", "));
        return fail(`the App is not installed for: ${missing.join(", ")}`, missing.map((entry) => `autopilot watch ${entry}`).join("; "));
      }),
    },
  ];

  checks.push(
    {
      name: "Grype database",
      run: async () => {
        // The age comes from the audit trail: reading the database needs a container, and doctor changes nothing.
        const present = dockerAnswers(["image", "inspect", GRYPE_IMAGE]).ok && dockerAnswers(["volume", "inspect", GRYPE_DB_VOLUME]).ok;
        return present ? grypeDbVerdict(auditLines("7d"), Date.now()) : skipped("the host has no Grype image or database yet: the first dependency scan fetches them");
      },
    },
    {
      name: "GitHub rate limit",
      run: withApp(async (_host, github) => {
        const { installation } = state;
        return installation === undefined ? skipped("the App is installed on nothing the host watches") : quotaVerdict(await github.rateLimit(installation));
      }),
    },
  );
  return checks;
}

function workflowJobs(dir: string): string[] {
  const folder = join(dir, ".github/workflows");
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((file) => /\.ya?ml$/.test(file))
    .flatMap((file) => workflowJobNames(readFileSync(join(folder, file), "utf8")));
}

// The same guardrails and the same clone as a job, so the host needs nothing that a job does not need.
function repoChecks(repo: Repo, state: State, work: string, actionsSecrets: number | undefined): Check[] {
  const name = `${repo.owner}/${repo.name}`;
  const onboard = `add the autopilot label to an issue in ${name}: the host opens a setup pull request`;
  const repoState: { installation?: number; dir?: string; config?: Config } = {};
  const withInstallation = (run: (github: GitHub, installation: number) => Promise<Verdict>) => async (): Promise<Verdict> =>
    state.github && repoState.installation !== undefined ? run(state.github, repoState.installation) : skipped("the App is not installed on the repo");
  const withDir = (run: (dir: string) => Promise<Verdict>) => async (): Promise<Verdict> => (repoState.dir ? run(repoState.dir) : skipped("the clone failed"));
  const withConfig = (run: (config: Config, dir: string) => Promise<Verdict>) => async (): Promise<Verdict> =>
    repoState.dir && repoState.config ? run(repoState.config, repoState.dir) : skipped("the config is missing or not valid");
  return [
    {
      name: "App installed",
      run: async () => {
        if (!state.github) return skipped("no working GitHub sign-in");
        repoState.installation = await state.github.findInstallation({ owner: repo.owner, repo: repo.name });
        return repoState.installation === undefined ? fail(`the App is not installed on ${name}`, `autopilot watch ${name}`) : ok();
      },
    },
    { name: "workflow changes before review", run: withInstallation(async (github, installation) => workflowSecretsVerdict(await github.canChangeWorkflows(installation), actionsSecrets)) },
    { name: "labels", run: withInstallation(async (github, installation) => labelsVerdict(await github.repo(installation, repo).listLabels(), name)) },
    {
      name: "clone",
      run: withInstallation(async (github, installation) => {
        const dir = join(work, "repo");
        await shallowClone(repo, await github.repo(installation, repo).token(false), dir);
        repoState.dir = dir;
        return ok();
      }),
    },
    {
      name: CONFIG_PATH,
      run: withDir(async (dir) => {
        const path = join(dir, CONFIG_PATH);
        if (!existsSync(path)) return fail(`${name} has no ${CONFIG_PATH}`, onboard);
        try {
          repoState.config = parseConfig(readFileSync(path, "utf8"), CONFIG_PATH);
          return ok(`verify.mode ${repoState.config.verify.mode}`);
        } catch (error) {
          return fail(error instanceof Error ? error.message : String(error), `edit ${CONFIG_PATH} to match schema/autopilot.schema.json`);
        }
      }),
    },
    {
      name: ".devcontainer",
      run: withDir(async (dir) => {
        if (!existsSync(join(dir, ".devcontainer")) && !existsSync(join(dir, ".devcontainer.json"))) {
          return existsSync(join(dir, CONFIG_PATH)) ? fail(`${name} has no .devcontainer/`, "add a .devcontainer/ to the repo") : skipped("the setup pull request adds it");
        }
        const refused = (problems: string[]) => fail(problems.map((problem) => `- ${problem}`).join("\n"), "change .devcontainer/ to pass the guardrails above");
        try {
          const { problems } = await inspectEnvironment(cliDevcontainer, realpathSync(dir), "autopilot-doctor");
          return problems.length === 0 ? ok() : refused(problems);
        } catch (error) {
          if (!(error instanceof EnvironmentRefused)) throw error;
          return refused(error.problems);
        }
      }),
    },
    { name: "check commands", run: withConfig(async (config) => checkCommandsVerdict(config)) },
    { name: "CI jobs", run: withConfig(async (config, dir) => ciJobsVerdict(config, workflowJobs(dir))) },
  ];
}

export async function doctorHost(hostFile: string, repo: Repo | undefined, actionsSecrets: number | undefined): Promise<number> {
  const state: State = {};
  let failed = await runDoctor(hostChecks(hostFile, state), console.log);
  if (!repo) return failed;
  console.log(`\n${section(`Repo ${repo.owner}/${repo.name}`)}`);
  const work = mkdtempSync(join(tmpdir(), "autopilot-doctor-"));
  try {
    failed += await runDoctor(repoChecks(repo, state, work, actionsSecrets), console.log);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  return failed;
}
