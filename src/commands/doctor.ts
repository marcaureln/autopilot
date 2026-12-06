import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { CHECKS_FAILED, fail, formatResult, ok, releaseVerdict, runDoctor, skipped, type Check } from "../core/doctor.ts";
import type { HostRef } from "../core/hosts.ts";
import type { Repo } from "../core/repo.ts";
import { installCommand, releaseId, requiredTools } from "../core/setup.ts";
import { clientRelease, found, forward } from "./client.ts";
import { doctorHost } from "./doctor-host.ts";
import { reach, type Connection } from "./host.ts";
import { HOSTS_PATH, loadHosts } from "./hosts.ts";

export type DoctorOptions = { hostFile: string; host: () => HostRef | undefined; repo: Repo | undefined };

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function clientChecks(): Check[] {
  return [
    ...requiredTools(false).map((tool): Check => ({ name: tool, run: async () => (found(tool) ? ok() : fail(`${tool} is not installed`, installCommand(tool, process.platform))) })),
    {
      name: "gh login",
      run: async () => {
        if (!found("gh")) return skipped("gh is not installed");
        return spawnSync("gh", ["auth", "status"], { stdio: "ignore" }).status === 0 ? ok() : skipped("gh is not logged in: only setup --own-app and init need it");
      },
    },
    {
      name: "hosts file",
      run: async () => {
        try {
          loadHosts();
          return ok(existsSync(HOSTS_PATH) ? HOSTS_PATH : "no hosts file yet");
        } catch (error) {
          return fail(message(error), `fix ${HOSTS_PATH}, or move it away`);
        }
      },
    },
  ];
}

// The repo's Actions secrets need admin rights on the repo, which the App does not have: gh asks with the login of the user.
function actionsSecretCount(repo: Repo): number | undefined {
  if (!found("gh")) return undefined;
  const result = spawnSync("gh", ["api", `repos/${repo.owner}/${repo.name}/actions/secrets`, "--jq", ".total_count"], { encoding: "utf8" });
  const count = Number(result.stdout.trim());
  return result.status === 0 && Number.isInteger(count) ? count : undefined;
}

function connectionChecks(target: string, savedName: string | undefined, connection: { remote?: Connection; usable: boolean }): Check[] {
  return [
    {
      name: `ssh ${target}`,
      run: async () => {
        try {
          connection.remote = await reach(target);
          return ok(connection.remote.name);
        } catch (error) {
          return fail(message(error), `ssh ${target} true`);
        }
      },
    },
    {
      name: "sudo without a password",
      run: async () => {
        const { remote } = connection;
        if (!remote) return skipped("no SSH connection");
        if (remote.sudo === "") return ok("not needed");
        if ((await remote.shell.capture(`${remote.sudo}-n true`)).code !== 0) {
          return fail(`sudo on ${target} asks for a password: autopilot runs sudo over SSH with no terminal`, `on the host: echo "$USER ALL=(ALL) NOPASSWD:ALL" | sudo tee /etc/sudoers.d/90-autopilot`);
        }
        connection.usable = true;
        return ok();
      },
    },
    {
      name: "release",
      run: async () => {
        const { remote } = connection;
        if (!remote) return skipped("no SSH connection");
        const { code, stdout } = await remote.shell.capture(`readlink ${remote.layout.current}`);
        if (code !== 0) return fail("the host has no installed release", `autopilot hosts add ${savedName ?? "<name>"} ${target}`);
        return releaseVerdict(clientRelease(), releaseId(stdout.trim()));
      },
    },
  ];
}

async function hostSection(options: DoctorOptions, actionsSecrets: number | undefined): Promise<number> {
  const repoArgs = [...(options.repo ? ["--repo", `${options.repo.owner}/${options.repo.name}`] : []), ...(actionsSecrets === undefined ? [] : ["--actions-secrets", String(actionsSecrets)])];
  let ref: HostRef | undefined;
  try {
    ref = options.host();
  } catch (error) {
    return runDoctor([{ name: "host", run: async () => fail(message(error), "pass --host <name | ssh-target | local>, or fix the hosts file") }], console.log);
  }
  if (!ref) {
    if (existsSync(options.hostFile)) {
      console.log("\nHost (this machine)");
      return doctorHost(options.hostFile, options.repo, actionsSecrets);
    }
    return runDoctor([{ name: "host", run: async () => fail("no host is set, and this machine has no host file", "autopilot hosts add <name> <ssh-target | local>") }], console.log);
  }
  console.log(`\nHost ${ref.savedName ?? ref.target}`);
  const connection: { remote?: Connection; usable: boolean } = { usable: false };
  let failed = await runDoctor(connectionChecks(ref.target, ref.savedName, connection), console.log);
  if (!connection.usable) return failed;
  const code = await forward(ref.target, ["doctor-host", ...repoArgs]);
  if (code === 0) return failed;
  if (code === CHECKS_FAILED) return failed + 1;
  return failed + (await runDoctor([{ name: "doctor on the host", run: async () => fail(`the command on the host exited with ${code}`, `autopilot update --host ${ref.target}`) }], console.log));
}

export async function doctor(options: DoctorOptions): Promise<number> {
  const { repo } = options;
  console.log("Client");
  let failed = await runDoctor(clientChecks(), console.log);
  failed += await hostSection(options, repo && actionsSecretCount(repo));
  if (!repo) for (const line of formatResult("repo", skipped("this folder is not a checkout of a GitHub repo: run doctor in one, or pass --repo <owner>/<repo>"))) console.log(line);
  console.log(failed === 0 ? "\nNo problem found." : `\n${failed} check${failed === 1 ? "" : "s"} failed.`);
  return failed === 0 ? 0 : 1;
}
