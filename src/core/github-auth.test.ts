import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deviceLogin, DEFAULT_APP, tokensOf, tokenStore, writeTokens, type Post, type UserTokens } from "./github-auth.ts";

const NOW = Date.parse("2026-12-06T10:00:00Z");
const HOUR = 3600 * 1000;

const grant = (access: string, refresh: string) => ({ access_token: access, expires_in: 28800, refresh_token: refresh, refresh_token_expires_in: 15897600, token_type: "bearer" });

const tokensCases: { name: string; answer: unknown; expected: UserTokens | { error: string } | RegExp }[] = [
  {
    name: "a grant with a refresh token",
    answer: grant("ghu_a", "ghr_a"),
    expected: { accessToken: "ghu_a", refreshToken: "ghr_a", expiresAt: "2026-12-06T18:00:00.000Z", refreshTokenExpiresAt: "2027-06-08T10:00:00.000Z" },
  },
  { name: "an error of the flow", answer: { error: "authorization_pending" }, expected: { error: "authorization_pending" } },
  { name: "a token that does not expire", answer: { access_token: "ghu_a", token_type: "bearer" }, expected: /Expire user authorization tokens/ },
  { name: "not an object", answer: "nope", expected: /no refresh token/ },
];

for (const { name, answer, expected } of tokensCases) {
  test(`device flow answer: ${name}`, () => {
    const result = tokensOf(answer, NOW);
    if (expected instanceof RegExp) {
      assert.ok("error" in result);
      assert.match(result.error, expected);
    } else assert.deepEqual(result, expected);
  });
}

function scripted(answers: unknown[]): { post: Post; calls: { url: string; form: Record<string, string> }[] } {
  const calls: { url: string; form: Record<string, string> }[] = [];
  return {
    calls,
    post: async (url, form) => {
      calls.push({ url, form });
      if (answers.length === 0) throw new Error(`no answer left for ${url}`);
      return answers.shift();
    },
  };
}

const START = { device_code: "dc", user_code: "ABCD-1234", verification_uri: "https://github.com/login/device", expires_in: 900, interval: 5 };

test("the device flow shows the code, waits while the user is away, slows down when asked, and returns the tokens", async () => {
  const { post, calls } = scripted([START, { error: "authorization_pending" }, { error: "slow_down" }, grant("ghu_a", "ghr_a")]);
  const shown: string[] = [];
  const waits: number[] = [];
  const tokens = await deviceLogin(post, (url, code) => shown.push(`${url} ${code}`), async (ms) => waits.push(ms));
  assert.deepEqual(shown, ["https://github.com/login/device ABCD-1234"]);
  assert.deepEqual(waits, [5000, 5000, 10000]);
  assert.equal(tokens.accessToken, "ghu_a");
  assert.deepEqual(calls[0], { url: "https://github.com/login/device/code", form: { client_id: DEFAULT_APP.clientId } });
  assert.equal(calls[1]?.form.grant_type, "urn:ietf:params:oauth:grant-type:device_code");
  assert.ok(!("client_secret" in (calls[1]?.form ?? {})), "the device flow sends no client secret");
});

const failures: { name: string; answers: unknown[]; error: RegExp }[] = [
  { name: "the user cancels", answers: [START, { error: "access_denied" }], error: /cancelled/ },
  { name: "the code expires", answers: [START, { error: "expired_token" }], error: /expired.*github login again/ },
  { name: "the App has no device flow", answers: [{ error: "device_flow_disabled", error_description: "Device Flow must be explicitly enabled for this App" }], error: /explicitly enabled.*Enable Device Flow/ },
];

for (const { name, answers, error } of failures) {
  test(`the device flow stops when ${name}`, async () => {
    await assert.rejects(deviceLogin(scripted(answers).post, () => undefined, async () => undefined), error);
  });
}

function savedTokens(tokens: Partial<UserTokens> = {}): string {
  const path = join(mkdtempSync(join(tmpdir(), "autopilot-token-")), "github-token");
  writeTokens(path, { accessToken: "ghu_old", refreshToken: "ghr_old", expiresAt: new Date(NOW + 2 * HOUR).toISOString(), refreshTokenExpiresAt: new Date(NOW + 1000 * HOUR).toISOString(), ...tokens });
  return path;
}

test("a token that is still valid is used as it is", async () => {
  const { post, calls } = scripted([]);
  assert.equal(await tokenStore(savedTokens(), post, () => NOW).token(), "ghu_old");
  assert.equal(calls.length, 0);
});

test("a token that expires soon is renewed once for concurrent requests, and the new tokens are saved with mode 600", async () => {
  const path = savedTokens({ expiresAt: new Date(NOW + 60_000).toISOString() });
  const { post, calls } = scripted([grant("ghu_new", "ghr_new")]);
  const store = tokenStore(path, post, () => NOW);
  assert.deepEqual(await Promise.all([store.token(), store.token()]), ["ghu_new", "ghu_new"]);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0]?.form, { client_id: DEFAULT_APP.clientId, grant_type: "refresh_token", refresh_token: "ghr_old" });
  assert.equal(JSON.parse(readFileSync(path, "utf8")).refreshToken, "ghr_new");
  assert.equal(statSync(path).mode & 0o777, 0o600);
});

test("when another process renewed the token first, its saved token is used", async () => {
  const path = savedTokens({ expiresAt: new Date(NOW + 60_000).toISOString() });
  const post: Post = async () => {
    writeTokens(path, { accessToken: "ghu_other", refreshToken: "ghr_other", expiresAt: new Date(NOW + 8 * HOUR).toISOString(), refreshTokenExpiresAt: new Date(NOW + 1000 * HOUR).toISOString() });
    return { error: "bad_refresh_token" };
  };
  assert.equal(await tokenStore(path, post, () => NOW).token(), "ghu_other");
});

const storeFailures: { name: string; path: () => string; answers: unknown[]; error: RegExp }[] = [
  { name: "no sign-in yet", path: () => join(mkdtempSync(join(tmpdir(), "autopilot-token-")), "github-token"), answers: [], error: /not signed in.*autopilot github login/ },
  { name: "the refresh token expired", path: () => savedTokens({ expiresAt: new Date(NOW - HOUR).toISOString(), refreshTokenExpiresAt: new Date(NOW - 1).toISOString() }), answers: [], error: /expired.*autopilot github login/ },
  { name: "GitHub refuses the refresh token", path: () => savedTokens({ expiresAt: new Date(NOW - HOUR).toISOString() }), answers: [{ error: "bad_refresh_token" }], error: /bad_refresh_token.*autopilot github login/ },
];

for (const { name, path, answers, error } of storeFailures) {
  test(`the token store says what to do when ${name}`, async () => {
    await assert.rejects(tokenStore(path(), scripted(answers).post, () => NOW).token(), error);
  });
}
