// The sign-in of an auth-dir harness (Codex, pi): `autopilot login` writes it to a host folder. A job
// gets a copy of the sign-in files only, never the host folder, and the host never takes a file back:
// the repo controls the job's container. A config file or an extension in a shared folder would run in
// the jobs of other repos, and a sign-in of another account would get their code. The cost: when a
// harness renews its token in a job and the old one stops working, the person signs in again.
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { LOCAL_LAYOUT } from "../core/layout.ts";

// One level under the state folder, so root never walks a path that the service user controls.
export function authDir(name: string): string {
  return join(LOCAL_LAYOUT.stateDir, `${name}-auth`);
}

export function hasSignIn(name: string, files: string[]): boolean {
  return files.some((file) => existsSync(join(authDir(name), file)));
}

// Returns the folder to mount at the harness's config folder. It starts with the sign-in files only.
export function copySignIn(hostDir: string, files: string[], jobDir: string): string {
  const home = join(jobDir, "signin-home");
  mkdirSync(home, { mode: 0o700 });
  for (const file of files) {
    const source = join(hostDir, file);
    if (existsSync(source)) copyFileSync(source, join(home, file));
  }
  return home;
}
