// How the host signs in to GitHub. Two ways:
// - The shared App (default): the user signs in once with the device flow, and the host acts as that
//   user, "via" the App. The flow needs only the App's public client ID, so no secret of the App
//   ever leaves its owner.
// - An own App (app_id in host.json): the host acts as the App's bot with the App's private key.
// https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app
import { randomBytes } from "node:crypto";
import { closeSync, constants, existsSync, fchownSync, openSync, readFileSync, renameSync, statSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Audit } from "./audit.ts";
import { claimId } from "./claim.ts";
import { createGitHub, createUserGitHub, type GitHub, type TokenSource } from "./github.ts";
import type { Host } from "./host.ts";
import { LOCAL_LAYOUT } from "./layout.ts";
import { readSecret } from "./secrets.ts";

export const SHARED_APP = { clientId: "Iv23liFadMGZLZENqCCA", slug: "marcaureln-autopilot" } as const;

const DEVICE_URL = "https://github.com/login/device";

export type UserTokens = { accessToken: string; expiresAt: string; refreshToken: string; refreshTokenExpiresAt: string };

// POSTs a form to github.com and returns the JSON answer. GitHub answers 200 with an `error` field
// for the expected failures of the flow (authorization_pending, slow_down, bad_refresh_token).
export type Post = (url: string, form: Record<string, string>) => Promise<unknown>;

export const postForm: Post = async (url, form) => {
  const response = await fetch(url, { method: "POST", headers: { accept: "application/json" }, body: new URLSearchParams(form) });
  if (!response.ok) throw new Error(`POST ${url}: GitHub answered ${response.status}`);
  return response.json();
};

const TOKEN_URL = "https://github.com/login/oauth/access_token";

function field(answer: unknown, name: string): unknown {
  return typeof answer === "object" && answer !== null ? Reflect.get(answer, name) : undefined;
}

export function tokensOf(answer: unknown, now: number): UserTokens | { error: string } {
  const error = field(answer, "error");
  if (typeof error === "string") return { error };
  const accessToken = field(answer, "access_token");
  const refreshToken = field(answer, "refresh_token");
  const expiresIn = field(answer, "expires_in");
  const refreshExpiresIn = field(answer, "refresh_token_expires_in");
  // Without a refresh token, the App does not expire its user tokens: the host could not keep a session.
  if (typeof accessToken !== "string" || typeof refreshToken !== "string" || typeof expiresIn !== "number" || typeof refreshExpiresIn !== "number") {
    return { error: "GitHub sent no refresh token: turn on 'Expire user authorization tokens' in the App settings" };
  }
  return { accessToken, refreshToken, expiresAt: new Date(now + expiresIn * 1000).toISOString(), refreshTokenExpiresAt: new Date(now + refreshExpiresIn * 1000).toISOString() };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// show gets the page and the code that the user types there.
export async function deviceLogin(post: Post, show: (url: string, code: string) => void, wait: (ms: number) => Promise<unknown> = sleep): Promise<UserTokens> {
  const start = await post("https://github.com/login/device/code", { client_id: SHARED_APP.clientId });
  const deviceCode = field(start, "device_code");
  const userCode = field(start, "user_code");
  const expiresIn = field(start, "expires_in");
  let interval = field(start, "interval");
  if (typeof deviceCode !== "string" || typeof userCode !== "string" || typeof expiresIn !== "number" || typeof interval !== "number") {
    throw new Error(`GitHub did not start the device flow: ${String(field(start, "error_description") ?? field(start, "error") ?? "no device code")}. Check that the App has "Enable Device Flow" on`);
  }
  show(DEVICE_URL, userCode);
  const deadline = Date.now() + expiresIn * 1000;
  while (Date.now() < deadline) {
    await wait(interval * 1000);
    const answer = tokensOf(await post(TOKEN_URL, { client_id: SHARED_APP.clientId, device_code: deviceCode, grant_type: "urn:ietf:params:oauth:grant-type:device_code" }), Date.now());
    if (!("error" in answer)) return answer;
    if (answer.error === "authorization_pending") continue;
    // GitHub asks for 5 more seconds between polls each time it says slow_down.
    if (answer.error === "slow_down") interval += 5;
    else if (answer.error === "access_denied") throw new Error("the sign-in was cancelled on GitHub");
    else if (answer.error === "expired_token") break;
    else throw new Error(`GitHub refused the sign-in: ${answer.error}`);
  }
  throw new Error("the code expired before the sign-in: run autopilot github login again");
}

// The token is refreshed 5 minutes before it expires, so a request never starts with a token that
// expires on the way.
const MARGIN_MS = 5 * 60 * 1000;

function readTokens(path: string): UserTokens {
  if (!existsSync(path)) throw new Error(`the host is not signed in to GitHub (no ${path}). From your computer, run autopilot github login`);
  const data: unknown = JSON.parse(readFileSync(path, "utf8"));
  const accessToken = field(data, "accessToken");
  const expiresAt = field(data, "expiresAt");
  const refreshToken = field(data, "refreshToken");
  const refreshTokenExpiresAt = field(data, "refreshTokenExpiresAt");
  if (typeof accessToken !== "string" || typeof expiresAt !== "string" || typeof refreshToken !== "string" || typeof refreshTokenExpiresAt !== "string") {
    throw new Error(`${path} is not a GitHub sign-in. Run autopilot github login again`);
  }
  return { accessToken, expiresAt, refreshToken, refreshTokenExpiresAt };
}

// Root runs `autopilot github login` and doctor, and the service user runs the service. A file in the
// state folder gets the owner of the folder, so the service can still read what root wrote. The
// service user owns the folder and could put a symlink at the tmp path, so root never chowns by path:
// O_NOFOLLOW and O_EXCL open a new file, and the chown goes through its descriptor.
function writeState(path: string, text: string): void {
  const tmp = `${path}.${process.pid}.tmp`;
  const fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    if (process.getuid?.() === 0) {
      const folder = statSync(dirname(path));
      fchownSync(fd, folder.uid, folder.gid);
    }
    writeSync(fd, text);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, path);
}

export function writeTokens(path: string, tokens: UserTokens): void {
  writeState(path, JSON.stringify(tokens) + "\n");
}

export function tokenStore(path: string, post: Post = postForm, now: () => number = Date.now): TokenSource {
  let refreshing: Promise<string> | undefined;

  async function refresh(used: UserTokens): Promise<string> {
    const answer = tokensOf(await post(TOKEN_URL, { client_id: SHARED_APP.clientId, grant_type: "refresh_token", refresh_token: used.refreshToken }), now());
    if (!("error" in answer)) {
      writeTokens(path, answer);
      return answer.accessToken;
    }
    // A refresh token works once. Another process (the service, doctor) may have used it and saved the next one.
    const saved = readTokens(path);
    if (saved.refreshToken !== used.refreshToken && Date.parse(saved.expiresAt) - MARGIN_MS > now()) return saved.accessToken;
    throw new Error(`GitHub refused to renew the sign-in (${answer.error}). From your computer, run autopilot github login`);
  }

  return {
    async token() {
      const tokens = readTokens(path);
      if (Date.parse(tokens.expiresAt) - MARGIN_MS > now()) return tokens.accessToken;
      if (Date.parse(tokens.refreshTokenExpiresAt) <= now()) throw new Error("the GitHub sign-in of the host expired (after 6 months). From your computer, run autopilot github login");
      refreshing ??= refresh(tokens).finally(() => {
        refreshing = undefined;
      });
      return refreshing;
    },
  };
}

export const tokenFile = (): string => join(LOCAL_LAYOUT.stateDir, "github-token");

// The claim id of an own App is keyed with the App key. With the shared App, each host keeps a random
// key of its own in the state folder.
function sharedAppClaimKey(): string {
  const path = join(LOCAL_LAYOUT.stateDir, "claim-key");
  if (!existsSync(path)) writeState(path, randomBytes(32).toString("hex"));
  return readFileSync(path, "utf8").trim();
}

export type HostGitHub = { github: GitHub; claimId(): string };

export function hostGitHub(host: Host, reason: string, audit: Audit): HostGitHub {
  if (host.app_id === undefined) {
    return { github: createUserGitHub({ tokens: tokenStore(tokenFile()), slug: SHARED_APP.slug }), claimId: () => claimId(host.name, sharedAppClaimKey()) };
  }
  if (host.secrets.app_key === undefined) throw new Error("host.json has an app_id but no secrets.app_key");
  const privateKey = readSecret(host.secrets.app_key, reason, audit);
  return { github: createGitHub({ appId: host.app_id, privateKey }, audit), claimId: () => claimId(host.name, privateKey) };
}
