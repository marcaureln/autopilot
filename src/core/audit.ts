import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { PlanGate, MergeGate } from "./gate.ts";
import { LOCAL_LAYOUT } from "./layout.ts";
import type { Risk } from "./risk.ts";
import type { IssueState, State } from "./state.ts";

// Values never go into an event, only names and references.
type AuditEvent =
  | { event: "secret.read"; reference: string; reason: string; result: "ok" | "failed" }
  | { event: "token.minted"; installation: number; repo: string; expires: string }
  | { event: "issue.claimed"; issue: string; host: string }
  | { event: "issue.closed"; issue: string; reason: "nothing to change" }
  | { event: "state.changed"; issue: string; from: IssueState; to: State }
  | { event: "gate.decided"; issue: string; gate: "plan"; planner: Risk; rules: Risk; final: Risk; scope: "ok" | "too_broad"; decision: PlanGate["event"] }
  | { event: "gate.decided"; issue: string; gate: "merge"; pull: number; planner: Risk | undefined; rules: Risk; merge: "auto" | "manual"; decision: MergeGate["decision"] }
  | { event: "checks.ran"; issue: string; pull: number; sha: string; results: Record<string, string> }
  | { event: "git.pushed"; repo: string; branch: string; head: string; base: string; commits: number; force: boolean }
  | { event: "pr.opened"; repo: string; pull: number; issue: number; branch: string }
  | { event: "pr.rebased"; repo: string; pull: number; issue: number; from: string; to: string }
  | { event: "pr.merged"; repo: string; pull: number; sha: string }
  | { event: "review.requested"; repo: string; pull: number; reviewers: string[] }
  | { event: "approval.accepted" | "approval.refused"; issue: string; editors: string[] }
  | { event: "retry.accepted" | "retry.refused"; issue: string; editors: string[] }
  | { event: "container.started"; name: string; image: string; mounts: string[]; env: string[]; caps: Record<string, string | number> }
  | { event: "container.ended"; name: string; exit: number; timed_out: boolean; duration_seconds: number }
  | { event: "container.removed"; name: string }
  | { event: "allowlist.changed"; action: "watch" | "unwatch"; entry: string; by: string | undefined }
  | { event: "github.login"; login: string; by: string | undefined }
  | { event: "harness.login"; harness: string; secret: string; by: string | undefined }
  | { event: "secrets.changed"; repo: string; action: "set" | "rm"; names: string[]; by: string | undefined };

export type Audit = (event: AuditEvent) => void;

export const AUDIT_TAG = "autopilot-audit";

function line(event: AuditEvent): string {
  return JSON.stringify({ at: new Date().toISOString(), ...event });
}

// Synchronous on purpose: a lost audit line fails the action.
function journal(event: AuditEvent): void {
  const result = spawnSync("systemd-cat", ["--identifier", AUDIT_TAG], { input: `${line(event)}\n` });
  if (result.status !== 0) throw new Error(`audit: systemd-cat failed (${result.error?.message ?? `exit ${result.status}`})`);
}

const logs = LOCAL_LAYOUT.logs;

export const auditLog: Audit =
  logs.kind === "journal"
    ? journal
    : (event) => {
        mkdirSync(dirname(logs.audit), { recursive: true });
        appendFileSync(logs.audit, `${line(event)}\n`);
      };

export function serviceLog(text: string): void {
  console.log(logs.kind === "files" ? `${new Date().toISOString()} ${text}` : text);
}
