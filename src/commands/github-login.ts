import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { Audit } from "../core/audit.ts";
import { createUserGitHub } from "../core/github.ts";
import { deviceLogin, postForm, DEFAULT_APP, tokenFile, tokenStore, writeTokens } from "../core/github-auth.ts";
import { loadHost } from "../core/host.ts";
import { restart, writeHost } from "./watch.ts";

// Runs on the host. The client opens the pages that it prints, so the token never passes through the client.
export async function githubLogin(hostFile: string, audit: Audit): Promise<void> {
  const host = loadHost(hostFile);
  if (host.app_id !== undefined) return console.log(`${host.name} uses its own App ${host.app_id} with its private key: it needs no sign-in`);
  const path = tokenFile();
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tokens = await deviceLogin(postForm, (url, code) => {
    console.log(`Type the code ${code} on the GitHub page, then approve autopilot. The code works for 15 minutes.`);
    console.log(`open: ${url}`);
  });
  writeTokens(path, tokens);
  const github = createUserGitHub({ tokens: tokenStore(path), slug: DEFAULT_APP.slug });
  const login = await github.appLogin();
  audit({ event: "github.login", login, by: process.env.SUDO_USER });
  console.log(`${host.name} is signed in to GitHub as ${login}`);
  // A new host works for the person who signed in, on their whole account. watch adds orgs and repos.
  const owners = host.owners.length > 0 ? host.owners : [login];
  const allow = host.allow.length > 0 ? host.allow : [login];
  if (owners !== host.owners || allow !== host.allow) {
    writeHost(hostFile, { ...host, owners, allow });
    console.log(`${owners.join(", ")} may start jobs. ${host.name} watches ${allow.join(", ")}`);
  }
  if ((await github.findInstallation({ owner: login })) === undefined) {
    console.log("Install the App on your account, on All repositories or on the repos that autopilot may work on.");
    console.log(`open: https://github.com/apps/${DEFAULT_APP.slug}/installations/new`);
  }
  restart(hostFile);
}
