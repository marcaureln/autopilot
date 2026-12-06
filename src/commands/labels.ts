import type { Audit } from "../core/audit.ts";
import { hostGitHub } from "../core/github-auth.ts";
import { loadHost } from "../core/host.ts";
import type { Repo } from "../core/repo.ts";
import { LABELS } from "../core/state.ts";

export async function createLabels(path: string, repo: Repo, audit: Audit): Promise<void> {
  const name = `${repo.owner}/${repo.name}`;
  const { github } = hostGitHub(loadHost(path), "labels: create the autopilot labels", audit);
  const installation = await github.findInstallation({ owner: repo.owner, repo: repo.name });
  if (installation === undefined) throw new Error(`The App is not installed on ${name}. Run autopilot watch ${name}, then run this command again.`);
  const created = await github.repo(installation, repo).createMissingLabels(LABELS);
  console.log(created.length === 0 ? `${name} has all the autopilot labels` : `${name}: created ${created.join(", ")}`);
}
