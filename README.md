<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/autopilot-wordmark-white.svg">
    <img alt="autopilot" src="assets/autopilot-wordmark-black.svg" width="320">
  </picture>
</p>

<p align="center">Turns issues into features, with coding agents on your own machine.</p>

> [!WARNING]
> autopilot is in early development. Try it on a test repo first.

## Set up

You need git, ssh and [mise](https://mise.jdx.dev/installing-mise.html) on your machine, a Claude Pro or Max account, and a host. The host is a Linux machine with Docker, or a Mac with OrbStack, Colima or Docker Desktop. It can be the machine you work on.

```sh
curl -fsSL https://marcaureln.com/autopilot/install.sh | sh
autopilot setup
```

The wizard installs autopilot on the host. It signs the host in to GitHub with the autopilot GitHub App and to Claude. To use your own GitHub App, run `autopilot setup --own-app`. The [setup reference](skills/autopilot/references/setup.md) gives each step.

A coding agent can do it for you. Paste this prompt into Claude Code, Codex or another agent:

```text
Set up autopilot for me (https://github.com/marcaureln/autopilot).
Install its agent skill with `npx skills add marcaureln/autopilot`, then follow the "Set up" section of the skill.
Ask me before each step that needs my browser or a secret value.
Never read, print or write a secret value yourself.
```

## Use it

Add the `autopilot` label to an issue that asks for one small change. The host writes a spec, builds the change, runs the checks and opens a pull request. Its labels and comments tell you when you must act. A repo with no config gets a setup pull request first.

If something does not work, run `autopilot doctor`.

- [The skill](skills/autopilot/SKILL.md): write issues, answer questions, approve specs, review pull requests, debug a blocked issue.
- [How it works](skills/autopilot/references/how-it-works.md): the loop, the checks, the harnesses, and what autopilot does not do.

## Development

```sh
mise install && pnpm install
pnpm check               # types + lint + tests
```

`pnpm lint:unused` (knip) and `pnpm lint:deps` (dependency-cruiser) look for dead code and import cycles. They run on your machine only, not in CI. Node runs the TypeScript files directly. There is no build step.
