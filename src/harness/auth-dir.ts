// The sign-in of an auth-dir harness (Codex, pi): `autopilot login` writes it to a host folder, and the
// harness renews its tokens in it. A job gets a copy of the sign-in files only, never the host folder:
// the repo controls the job's container, and a config file or an extension that it put in a shared
// folder would run in the jobs of other repos.
import { closeSync, constants, copyFileSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LOCAL_LAYOUT } from "../core/layout.ts";

// One level under the state folder, so root never walks a path that the service user controls.
export function authDir(name: string): string {
  return join(LOCAL_LAYOUT.stateDir, `${name}-auth`);
}

export function hasSignIn(name: string, files: string[]): boolean {
  return files.some((file) => existsSync(join(authDir(name), file)));
}

const MAX_BYTES = 1024 * 1024;

// The job's container could leave a symlink in place of a sign-in file, to make the host read another
// of its files. O_NOFOLLOW refuses a symlink, and only a small regular file counts.
function readPlainFile(path: string): string | undefined {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch {
    return undefined;
  }
  try {
    const stat = fstatSync(fd);
    return stat.isFile() && stat.size <= MAX_BYTES ? readFileSync(fd, "utf8") : undefined;
  } finally {
    closeSync(fd);
  }
}

// A job runs one harness, so these names in the job folder are enough.
const HOME = "signin-home";
const BEFORE = "signin-before";

// Returns the folder to mount at the harness's config folder. It starts with the sign-in files only.
export function copySignIn(hostDir: string, files: string[], jobDir: string): string {
  const home = join(jobDir, HOME);
  const before = join(jobDir, BEFORE);
  mkdirSync(home, { mode: 0o700 });
  mkdirSync(before, { mode: 0o700 });
  for (const file of files) {
    const source = join(hostDir, file);
    if (!existsSync(source)) continue;
    copyFileSync(source, join(home, file));
    copyFileSync(source, join(before, file));
  }
  return home;
}

function parsed(text: string | undefined): unknown {
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

// After the job: a sign-in file that the harness renewed goes back to the host folder, unless another
// job renewed it first (a refresh token works once, so the newer one must win). The job's container is
// the repo's: a file for another account would send the code of the next repos to that account, so the
// host keeps only a file for the account that signed in.
export function saveRenewedSignIn(hostDir: string, files: string[], jobDir: string, account: (signIn: unknown) => string | undefined): void {
  for (const file of files) {
    const before = readPlainFile(join(jobDir, BEFORE, file));
    const after = readPlainFile(join(jobDir, HOME, file));
    const hostPath = join(hostDir, file);
    if (after === undefined || after === before || readPlainFile(hostPath) !== before) continue;
    const signedIn = account(parsed(before));
    if (signedIn === undefined || account(parsed(after)) !== signedIn) continue;
    const tmp = `${hostPath}.${process.pid}.tmp`;
    writeFileSync(tmp, after, { mode: 0o600, flag: "wx" });
    renameSync(tmp, hostPath);
  }
}
