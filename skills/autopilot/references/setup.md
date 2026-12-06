# Set up autopilot

By default, the host uses the autopilot GitHub App. The user signs the host in to GitHub with a code, and the host acts as the user. Each person keeps their own host, their own Claude sign-in and their own secrets. To use an App of their own instead, see "Your own GitHub App" in step 4.

Ask the user for these values before you start. Do not guess them:

- The SSH target of the host (`user@my-host`, or a `Host` alias of `~/.ssh/config`), or `local` for this machine.
- A short name for the host (`pi`). The commands use this name.

The agent can run the commands that print no secret. The user runs each command marked "(user)", in their own terminal.

## 1. Prerequisites

On the user's machine (the client):

- `mise`, `curl`, `tar` for the install. `git` and `ssh`.
- Nothing else. The client needs no Docker, no Claude Code and no `gh`. Only your own GitHub App (step 4) needs `gh`, signed in as the owner (`gh auth status`).
- A Claude Pro or Max account. The user signs it in on the host, in step 5.

On the host:

- Linux: systemd, [Docker Engine](https://docs.docker.com/engine/install/) with its [Compose plugin](https://docs.docker.com/compose/install/linux/), and for [rootless Docker](https://docs.docker.com/engine/security/rootless/) (the default) the rootless extras, `newuidmap` (package `uidmap`) and a systemd user session (package `dbus-user-session`). On Debian and Ubuntu, setup installs `mise` from its apt repository.
- macOS: OrbStack, Colima or Docker Desktop, running (`docker info` works), with Docker Compose (Colima: `brew install docker-compose`). With Homebrew, setup installs `mise`. The Mac must not sleep, and the user must stay logged in.
- The SSH user can run `sudo` with no password prompt (Linux).

Setup checks these and prints an install link for each missing one. It does not install Docker.

## 2. Install the client

```sh
curl -fsSL https://marcaureln.com/autopilot/install.sh | sh
autopilot --help
```

The command goes to `~/.local/bin/autopilot`. If the install prints that `~/.local/bin` is not in `PATH`, add it. `autopilot update` installs the latest release later, on this machine and on the host.

To go back to an older release, install it on this machine, then install the same release on the host. `hosts add` installs the release of this machine, and it keeps the host file and the secrets:

```sh
curl -fsSL https://marcaureln.com/autopilot/install.sh | sh -s -- v0.2.0
autopilot hosts add <name> <ssh-target | local>
```

## 3. Run the wizard

Ask the user to run `autopilot setup` in their own terminal (user). It is interactive. It uses the default host of the hosts file if there is one, and else asks for the host. It saves the host under the host part of its SSH target. If that name is not valid (for example for `user@[fe80::1]`), it stops before it changes anything: ask the user to pass `--name <name>`.

The wizard does steps 4 to 7. It installs the host and signs it in to GitHub, where the user types a code and installs the App. It signs Claude Code in on the host, where the user pastes the token of `claude setup-token`. Then the host watches the user's account. At the end, it runs `autopilot doctor`. You can run it again safely, because it fixes only what is missing. Then go to step 8.

If `setup` stops on a step, do that step and the next ones by hand.

### Without prompts

Put the answers in a file ([schema](../../../schema/setup.schema.json)), then run `autopilot setup --config setup.json --yes`:

```json
{
	"$schema": "https://raw.githubusercontent.com/marcaureln/autopilot/main/schema/setup.schema.json",
	"host": "user@my-host",
	"alias": "ap"
}
```

The GitHub sign-in still needs the user in the browser. Setup prints the code and waits. Give the Claude token in `CLAUDE_CODE_OAUTH_TOKEN`, from `claude setup-token` on any machine. The file never holds a secret value.

## 4. GitHub

With the autopilot GitHub App, the host signs in to GitHub as the user (user):

```sh
autopilot github login
```

It prints a code and opens `https://github.com/login/device`. The user types the code and approves autopilot. If the App is not installed on the user's account, the command then opens its install page. Install it on "All repositories", or on the repos that autopilot may work on. The token stays on the host, in `/var/lib/autopilot/github-token` (Linux) or `~/.autopilot/state/github-token` (macOS). The host renews it by itself. After 6 months without a renewal, run `autopilot github login` again.

The first sign-in makes the user the owner, and the host watches the user's whole account. Pull requests and comments show the user's name, and GitHub marks them as made through the App. autopilot does not ask the user to review their own pull requests: GitHub does not allow it. Merge them yourself when they wait for a review.

### Your own GitHub App

Use your own GitHub App for a bot identity (`<name>[bot]`), or for an organization that does not allow the autopilot GitHub App. Run `autopilot setup --own-app` (user). It creates the App through GitHub's manifest flow and saves its key in `~/.config/autopilot/app-key.pem` (mode 600). `autopilot hosts add` pushes the key from there. The App gets the Workflows permission, so the agents can change files in `.github/workflows/`. A person still reviews each such pull request. To create the App without this permission, answer no to the Workflows question. A setup file with `app_id` (and `app_key`, the path of its `.pem` file) uses an App that you already have.

Otherwise, the user creates it by hand at GitHub > Settings > Developer settings > GitHub Apps > New GitHub App:

- Name: `<login>-autopilot`.
- Webhook: off (clear "Active"). autopilot polls GitHub.
- Repository permissions: Contents read and write, Issues read and write, Pull requests read and write, Commit statuses read and write, Metadata read. Add Workflows read and write to let the agents change GitHub Actions workflows.
- Where it can be installed: "Only on this account", or "Any account" to allow organizations.
- After the creation: note the App ID, then generate a private key (a `.pem` file).

### Add the Workflows permission

Without the Workflows permission, autopilot does not change files in `.github/workflows/`. `autopilot setup` does not change an existing App. When the answer to its question is yes and the App does not have the permission, it shows these steps:

1. Open the App settings (GitHub > Settings > Developer settings > GitHub Apps > the App), then "Permissions & events" (user).
2. Set "Workflows" (Repository permissions) to "Read and write", then save (user).
3. Accept the new permission on the installation page of each account where the App is installed (user). GitHub sends an email with the link.

The host sees the permission at the next job.

## 5. Claude Code

The agents use the user's Claude account. The user signs it in on the host (user):

```sh
autopilot login
```

It runs `claude setup-token` on the host, in the user's terminal (over `ssh -t`). The user opens the link that it prints, signs in, pastes the code back, and then pastes the token that it prints at the hidden prompt. The token goes to `claude-token` in the secrets folder of the host, and the service restarts. To replace a wrong or expired token, run `autopilot login` again.

## 6. Host

`autopilot setup` does this step. By hand (user):

```sh
autopilot hosts add pi user@my-host                                  # the autopilot GitHub App
autopilot hosts add mac local                                        # this machine
autopilot hosts add pi user@my-host --owner <login> --app-id <id>    # your own GitHub App
```

It writes `host.json` if the host has none, installs the latest release and starts the service. It pushes each secret that the host does not have, over SSH on stdin:

- With your own GitHub App, the App key, from `--app-key <pem file>`, else from `~/.config/autopilot/app-key.pem`. It checks that the key opens the App first.
- The Claude token, from `CLAUDE_CODE_OAUTH_TOKEN`, else from a hidden prompt. If Claude Code is on the machine, it offers to run `claude setup-token`. `autopilot login` (step 5) does the same with no Claude Code on the client.

The files are `claude-token` (and `app-key.pem` for your own GitHub App) in `/etc/autopilot/secrets` (Linux: owner root, group `autopilot`, mode 640) or in `~/.autopilot/secrets` (macOS: mode 600). `--owner` and `--app-id` are for your own GitHub App, and only the first time. Without them, the host uses the autopilot GitHub App: run `autopilot github login` (step 4) after it. Run it again to repair a host. Each step checks before it acts, and it does not ask again for a secret that the host has. A re-run keeps a file that exists, so a wrong secret stays on the host. To replace one, for example a wrong Claude token, remove its file (`/etc/autopilot/secrets/claude-token` on Linux, `~/.autopilot/secrets/claude-token` on macOS), then run the same `autopilot hosts add` command again. It asks only for the missing secret, writes it and restarts the service. The host name in claim comments is the short `hostname` of the host.

With the autopilot GitHub App, `host.json` has one owner, the user who signed in. To add an owner, edit `owners` in `host.json` on the host (`/etc/autopilot/host.json` on Linux, `~/.autopilot/host.json` on macOS), then run `autopilot hosts add` again.

At the end, `hosts add` saves the host in `~/.config/autopilot/hosts.json`. The first host that you add becomes the default host, so the next commands act on it. Check it with `autopilot hosts`. To act on another host, pass `--host <name>`, or make it the default with `autopilot hosts default <name>`. The hosts file is `~/.config/autopilot/hosts.json`, or `$XDG_CONFIG_HOME/autopilot/hosts.json`.

How the client finds and reaches a host:

- A command takes its host from `--host`, else `AUTOPILOT_HOST`, else the default host of the hosts file. If the value is a name in the hosts file, the command uses the SSH target of that host. If not, it uses the value as an SSH target, or as `local`.
- The client gives the target to `ssh` as it is, so a `Host` alias of `~/.ssh/config` works. A name in the hosts file wins over a `Host` alias of the same name.
- The client forwards each host command over SSH, with `--host=`. Under `sudo`, the host also skips its hosts file. So a forwarded command never reads the hosts file on the host.
- A command that the user types on a host that has a hosts file acts on that file's default host. Tell the user to pass `--host local` to act on the host itself.
- An old client sends no `--host=` to a macOS host. A macOS host that has a hosts file then forwards the command again. Update the client with `autopilot update`.

## 7. Watch more repos

With the autopilot GitHub App, the host already watches the user's account. Add an organization or a single repo:

```sh
autopilot watch example-org/app      # one repo
autopilot watch example-org          # every repo of an account
```

If the App is not installed on that account, the command prints the install page and opens it. The user installs the App on the repo there. You can run `autopilot watch` again safely.

## 8. Onboard the repo

The simplest way is an issue. The user writes an issue in the repo and adds the `autopilot` label. A repo with no `.github/autopilot.json` gets a "Set up autopilot" pull request from the host first. For an empty repo, the issue says what to build, for example "A 2D platformer in Godot 4". Read the pull request with the user, then merge it. The issue then continues.

`autopilot init` does the same from the user's machine, with more control. It needs Docker on that machine. `init` clones the repo itself, so no checkout is necessary. Its agent runs in Docker on the user's machine, so it needs the Claude token: from `CLAUDE_CODE_OAUTH_TOKEN`, else from a hidden prompt (user).

```sh
autopilot init --repo example-org/app
```

An agent writes `.devcontainer/` (only if the repo has none), the check commands and a draft `AGENTS.md`. Then `init` checks `.devcontainer/` with the guardrails, starts it (which runs the install), runs each check once, creates the five labels, and opens a pull request from the user's account, on the branch `autopilot/onboarding`. It works for any language. You can run it again safely, because it updates the same pull request. With a host (the default host, or `--host`), it also watches the repo.

Ask the user for skills and notes before you run it. `--skill <source>` (repeatable, `github.com/<owner>/<repo>[//<path>][#<ref>]` or a host path) gives the agent a skill and adds it to `skills.planner` and `skills.builder`. `--notes <file>` adds the user's own instructions to the prompt, for example "the tests need Postgres 18".

`init` keeps an existing `.devcontainer/` and does not change it, even when it is out of date (for example the file of an older autopilot stack pack). If a check fails in the pull request but passes on the user's machine, see "Debug the dev container" in SKILL.md.

A config from an older autopilot has a `stack` field. autopilot then stops each issue with an invalid config. Run `autopilot init` again to fix it.

Read the pull request with the user, then merge it. Its "Environment" section names the image, the services, the install, and why. autopilot needs `.github/autopilot.json` on the default branch. `init` sets `"merge": "auto"`, so the merge gate merges low-risk pull requests with no review. Change it to `"manual"` to review each pull request.

## 9. Check

```sh
autopilot status
```

The service is `active` (Linux) or `running` (macOS), and `watch` lists the repo. If a log line shows `the secret file ... is missing or empty`, run `autopilot hosts add` again. Then create a small first issue with the `autopilot` label (see SKILL.md), and follow it with `autopilot logs`.

## Use OpenCode for a role

A role can use OpenCode instead of Claude Code. OpenCode uses a provider API key. A Claude subscription does not work with OpenCode.

1. Add the key to the host (user):

   ```sh
   autopilot login opencode                            # asks which provider, then the key
   autopilot login opencode --api-key OPENAI_API_KEY   # or name the env var that OpenCode reads
   ```

   The command adds `"OPENAI_API_KEY": "file:openai_api_key"` to `secrets.api_keys` in `host.json`. It writes the key to the secrets folder of the host and restarts the service. It reads the key from the env var of that name, else from a hidden prompt.
2. In `.github/autopilot.json`, set the harness of the role:

   ```json
   "builder": { "harness": "opencode", "model": "anthropic/claude-sonnet-5-5", "effort": "high" }
   ```

The model is `<provider>/<model>`. The effort is the model variant: if the model has no variant with that name, the run fails. Only OpenCode gets the API keys. It reads the repo's `AGENTS.md`. `autopilot init` always uses Claude Code.

You trust the repo with the API key in the same way as with the Claude token. The builder runs in the repo's dev container, and the repo controls that container: its image, its install commands, and the commands that the agent runs, such as the tests. All of them can read the key. autopilot stops only a repo config file or a dev container env var from sending the key to another server. OpenCode does not read the repo's `opencode.json` or `.opencode/`. The agent starts without the `OPENCODE_*` and `XDG_*` env vars of the dev container. The OpenCode config folder in the container is a read-only folder of the host.

## Use pi, Codex or Antigravity for a role

Sign the harness in on the host (user), then set it for the role in `.github/autopilot.json`, as for OpenCode. Onboarding always uses Claude Code.

| Harness | Sign-in | `autopilot login` | Model |
| --- | --- | --- | --- |
| `pi` | A subscription sign-in of pi (ChatGPT, GitHub Copilot), or a provider API key | `autopilot login pi`, or `autopilot login pi --api-key OPENAI_API_KEY` | `<provider>/<model>`, such as `openai/gpt-6` |
| `codex` | A ChatGPT sign-in with a device code, or `OPENAI_API_KEY` | `autopilot login codex`, or `autopilot login codex --api-key OPENAI_API_KEY` | A Codex model, such as `gpt-6-codex` |
| `antigravity` | `GEMINI_API_KEY` only | `autopilot login antigravity` | An Antigravity model, such as `gemini-4-neon-high` |

- Codex: before the device code login, the user turns on device code login in the ChatGPT security settings (user). With a ChatGPT sign-in, Codex can add a `Co-authored-by` line to commits. autopilot refuses such a commit, so turn off commit attribution in the ChatGPT settings, or use an API key.
- pi with a Claude Pro or Max sign-in bills extra usage per token, not the plan. Use Claude Code for a Claude subscription.
- Antigravity is experimental. With no terminal, it can hang or stop with no answer. autopilot then stops the job at its timeout, or when the agent writes no result. Google does not allow its account sign-in in other tools, so it needs an API key.
- A job gets a copy of the pi or Codex sign-in, not the host folder. The host never takes the copy back, so a repo cannot change the sign-in that the jobs of other repos use. If the harness renews its token in a job and the old token stops working, the next jobs fail with a sign-in error. Then run `autopilot login <harness>` again, or use an API key, which does not expire. The sign-in is in `/var/lib/autopilot/<harness>-auth` (Linux) or `~/.autopilot/state/<harness>-auth` (macOS). To sign in again, run `autopilot login <harness>` again.

## Several hosts

Run `autopilot setup --host <ssh-target> --name <name>` for each host, or steps 4 to 6 by hand. Pass `--host <name>` to act on a host that is not the default. Hosts can watch the same repos. The oldest claim comment on an issue decides which host works on it.
