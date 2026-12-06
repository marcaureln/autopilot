# How autopilot works

autopilot is one process on a host that you own, with no server, no queue and no database. GitHub is the only interface, and it holds all the state.

## The loop

```mermaid
flowchart TB
    A([autopilot label]) --> S[Planner writes a spec]
    S --> PG{Plan gate}
    PG -- unclear --> Q[Asks questions] --> S
    PG -- changes a workflow --> P[Waits for your approval] --> B
    PG -- nothing to change --> D([Closes the issue])
    PG -- ok --> B[Builder implements in a devcontainer]
    B --> C[Checks: lint, types, tests, scans]
    C -- fail, max 3 rounds --> B
    C -- pass --> MG{Merge gate}
    MG -- low risk --> M([Auto-merge])
    MG -- high risk --> R([Waits for your review])
```

Models propose and rules decide. The risk rules are deterministic, and a model can raise the risk but never lower it.

- **Environment.** The repo's own `.devcontainer/` runs the install, the checks and the agent, so any language works. The host refuses a dev container that reaches outside its container, and it cuts the network during the checks.
- **Checks.** The repo's commands and three scanners (Semgrep, Grype, TruffleHog) run on the host. With `"verify": { "mode": "ci" }`, the host waits for the repo's GitHub Actions jobs instead. [marcaureln/actions](https://github.com/marcaureln/actions) has the scanners as actions.
- **Secrets.** `autopilot secrets set <NAME>` keeps a value in a file on the host. Only the check commands get it, never the agent.
- **Hosts.** A host is a systemd service (Linux) or a launchd agent (macOS). The client keeps their names in a hosts file. Several hosts can watch the same repos.
- **GitHub.** By default, the host acts as you through the autopilot GitHub App. You can create your own App instead, so that a bot acts for autopilot. See [setup](setup.md).

Each repo is configured in `.github/autopilot.json` ([schema](../../../schema/autopilot.schema.json)). Onboarding sets `"merge": "auto"`, so the merge gate merges a low-risk pull request with no review. Set `"merge": "manual"` to review each pull request.

## The parts

- Agent harnesses, per role: [Claude Code](../../../src/harness/claude.ts), [OpenCode](../../../src/harness/opencode.ts), [pi](../../../src/harness/pi.ts), [Codex](../../../src/harness/codex.ts) and [Antigravity](../../../src/harness/antigravity.ts) (experimental).
- Environment: [the repo's dev container](../../../src/core/environment.ts), with [guardrails](../../../src/core/devcontainer.ts).
- Checks: [commands and scanners](../../../src/core/checks.ts), on the host or in CI.
- Risk: [rules](../../../src/core/risk.ts) and [gates](../../../src/core/gate.ts).
- GitHub: [the client](../../../src/core/github.ts) and [the sign-in](../../../src/core/github-auth.ts).

## Out of scope

autopilot does one job. It does not do these things, on purpose:

- **Network control.** It does not filter what the agents reach on the internet. Set that up on the host.
- **Learning by itself.** It does not change its own prompts. Improve your skills and your `AGENTS.md`.
- **A database.** GitHub holds the state.
- **A UI.** You work in GitHub: issues, labels, comments and pull requests.
- **Project management.** No boards, priorities or roadmaps. autopilot works on each labeled issue. Plan in GitHub Projects or in the tool you like.
- **Project templates.** Each repo brings its own dev container.
- **A hosted service.** It runs on your machines, with your accounts.

## References

- [Claude Code devcontainer](https://github.com/anthropics/claude-code/tree/main/.devcontainer), [Dev Container CLI](https://github.com/devcontainers/cli) and the [Dev Container specification](https://containers.dev/).
- [pstack](https://github.com/michael-denyer/pstack-claude) and [superpowers](https://github.com/obra/superpowers): skills for the planner and the builder.
