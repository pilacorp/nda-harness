# Install NDA Harness

Start with [OpenCode 2](#1-install-opencode-2), then choose the profile you want.

| Goal | Follow | Credential |
| --- | --- | --- |
| Use the NDA agents, commands and review workflow | [Install the pack](#2-install-the-nda-pack) and [configure OmniRoute](#3-configure-the-omniroute-provider) | Personal OmniRoute API key |
| Connect an existing OpenCode profile to the team gateway | [OmniRoute v2 plugin](#existing-profile-with-the-omniroute-v2-plugin) | Personal OmniRoute API key |
| Use a personal OpenCode Go subscription directly | [OpenCode Go](#connect-opencode-go) | OpenCode account with Go access |

**OpenCode Go is an optional model subscription.** You install the OpenCode client and
connect your account inside it. The NDA pack only permits the `omniroute` provider.
You can use the pack without buying Go. Keep direct Go access in a separate profile.

## 1. Install OpenCode 2

These examples use Bash on macOS or Linux. On Windows, run the shell instructions
inside WSL with the tools installed there. Use one installation method from the
[official OpenCode instructions](https://opencode.ai/docs/).

**macOS with Homebrew**

```bash
brew install anomalyco/tap/opencode-v2
```

**macOS or Linux with npm**

```bash
npm install -g @opencode/cli
```

**Alternative for macOS or Linux**

```bash
curl -fsSL https://opencode.ai/v2/install | bash
```

Open a fresh terminal. Verify which executable your shell finds.

```bash
command -v opencode
opencode --version
```

Use OpenCode 2.0.18 or newer in the 2.x series. This pack was checked with
`v2.5.1`. If you see 1.x, run `type -a opencode` and put the v2 binary first in
`PATH`. T3 Code is optional.

### Connect OpenCode Go

Skip this section if you only need the NDA pack. Use your personal profile outside
any project that restricts providers. Check your workspace's subscription in the
[OpenCode Console](https://opencode.ai/auth). If you need to subscribe, review the
[Go plans and usage limits](https://opencode.ai/docs/console/go/) first.

1. Start `opencode` in your regular terminal.
2. Enter `/connect`, choose **OpenCode** and complete account sign-in. Choose the
   workspace with Go access if prompted.
3. Enter `/models` and select a model included in your plan.
4. Send a short prompt such as `Reply with exactly GO_OK`. This uses your plan.
   Check the selected model in the UI before sending project content.

If you only want Go, you can stop here. For other direct integrations, see the
[OpenCode provider guide](https://opencode.ai/docs/providers/).

## 2. Install the NDA pack

You need Git, Bash, Python 3, curl and access to this repository. Node.js is needed
for the plugin test suites. Use a fresh terminal for the following steps so the
profile and exported keys stay separate from your usual environment.

```bash
git clone --branch dev https://github.com/pilacorp/nda-harness.git
cd nda-harness
bash
```

If you already have a checkout, start Bash at its root. Run the remaining blocks
in this same Bash session. These commands use a dedicated home and an empty demo
project. For a real project, set `NDA_PROJECT` to its absolute path before preview.
Setup writes a project overlay under `.opencode/` when you apply.

```bash
umask 077
NDA_REPO="$PWD"
NDA_HOME="$HOME/.local/share/nda-opencode-home"
NDA_PROJECT="$NDA_HOME/demo"
mkdir -p "$NDA_HOME" "$NDA_PROJECT"
chmod 700 "$NDA_HOME"
opencode/scripts/setup.sh --home "$NDA_HOME" --project "$NDA_PROJECT"
```

Check the preview paths. Use a new directory if this home already contains a
different profile. Setup refuses your real home. Keep the isolated home private
because the rollback manifest can contain original configuration.

Define a helper that sets the isolated paths for a single command. Recreate it and
the three path variables when returning in a new shell.

```bash
nda_oc() (
  export HOME="$NDA_HOME"
  export XDG_CONFIG_HOME="$NDA_HOME/.config" XDG_DATA_HOME="$NDA_HOME/.local/share"
  export XDG_CACHE_HOME="$NDA_HOME/.cache" XDG_STATE_HOME="$NDA_HOME/.local/state"
  cd "$NDA_PROJECT" || exit 1
  opencode "$@"
)
```

**Review capture before applying.** Applying opts into the official OpenViking
plugin, which can capture prompts, tool output and child sessions. Start with memory
disabled for the first check. Install the pinned plugin before staging so that
`plugin add` cannot invalidate the pack's rollback checksums.

```bash
export OPENVIKING_MEMORY_ENABLED=0 OPENVIKING_AUTO_CAPTURE=0
nda_oc plugin add @openviking/opencode-plugin@2026.12.25
opencode/scripts/setup.sh --apply --home "$NDA_HOME" --project "$NDA_PROJECT"
```

Expect `Staged NDA OpenCode pack in isolated profile.` The pack includes
`nda-decision` and the Superpowers skills. No separate Superpowers plugin is needed.

## 3. Configure the OmniRoute provider

Get your personal gateway key from the team. Keep it out of Git, command arguments
and shell history. The built-in [provider template](opencode/templates/opencode.jsonc)
reads the following environment variables. The Railway URL below targets **staging**.

```bash
export OMNIROUTE_BASE_URL=https://omniroute-staging-7fc631a7.up.railway.app/v1
read -rsp 'OmniRoute API key: ' OMNIROUTE_API_KEY; echo
export OMNIROUTE_API_KEY
printf 'Authorization: Bearer %s\n' "$OMNIROUTE_API_KEY" |
  curl -fsS -H @- "$OMNIROUTE_BASE_URL/models" |
  python3 -c 'import json,sys; print("\n".join(m["id"] for m in json.load(sys.stdin)["data"]))' |
  grep -Fx implement
```

If the command prints `implement`, you can use that combo for all three roles for
the first run. Otherwise remove the last pipe and grep to see the full catalog,
then choose authorized IDs. Model IDs are sent to the gateway as written.

```bash
export OMNIROUTE_MODEL_MAIN=implement
export OMNIROUTE_MODEL_SMALL=implement
export OMNIROUTE_MODEL_SPECIALIST=implement
```

| Alias in OpenCode | Environment variable | Role |
| --- | --- | --- |
| `omniroute/main` | `OMNIROUTE_MODEL_MAIN` | Orchestration and coding |
| `omniroute/small` | `OMNIROUTE_MODEL_SMALL` | Titles, summaries and compaction |
| `omniroute/specialist` | `OMNIROUTE_MODEL_SPECIALIST` | Spec author, explorer and reviewer |

Choose a cheaper small model and a dedicated reviewer if available. See
[env.example](opencode/templates/env.example) for optional classifier settings.
The shell exports expire when you exit Bash. For repeat use, have your secret
manager supply the keys to the process that starts OpenCode.

## 4. Verify the installation

```bash
opencode/scripts/diagnose.sh --home "$NDA_HOME" --project "$NDA_PROJECT"
nda_oc models --standalone
```

Expect the three aliases above. Missing OpenViking credentials are acceptable.
Seeing aliases verifies local configuration. The following check sends a real
request and can incur provider charges.

```bash
nda_oc run --standalone --agent nda-orchestrator --model omniroute/main \
  'Do not use tools. Reply with exactly NDA_OK.'
```

Expect `NDA_OK`. Start the interactive session with `nda_oc --standalone`. Select
`nda-orchestrator`, then use `/develop`, `/review` or `/verify`. The
[command files](opencode/commands/) include plain prompt alternatives.

## 5. Enable OpenViking memory optionally

Only continue if you consent to [capture and recall](opencode/README.md#memory).
Use your own OpenViking **user** key. Never use the root key, an administrator
credential or the OmniRoute key.

```bash
export OPENVIKING_URL=https://openviking-staging.up.railway.app
read -rsp 'OpenViking user key: ' OPENVIKING_API_KEY; echo
export OPENVIKING_API_KEY
printf 'X-API-Key: %s\n' "$OPENVIKING_API_KEY" |
  curl -sS -H @- -o /dev/null -w '%{http_code}\n' "$OPENVIKING_URL/api/v1/fs/ls?uri=viking://"
```

After HTTP 200, run `unset OPENVIKING_MEMORY_ENABLED OPENVIKING_AUTO_CAPTURE` and
start a new `nda_oc --standalone` session. To disable memory again, set both flags
to `0` and restart. The [Railway guide](docs/railway-staging.md#openviking) explains
file-based credentials, precedence and pending writes. Changes to a shared
`ovcli.conf` can affect other clients.

## 6. Connect T3 Code optionally

To reuse the isolated profile, start a local OpenCode server in the configured
Bash session and leave it running.

```bash
nda_oc serve --hostname 127.0.0.1 --port 4096
```

1. In T3 Code, open **Settings → Providers** and enable **OpenCode**.
2. Set **Server URL** to `http://127.0.0.1:4096`. This field expects the OpenCode
   server. The Railway gateway belongs in `OMNIROUTE_BASE_URL`.
3. Refresh provider status, open the project model picker and select
   `omniroute/main`. Confirm that the NDA agents are visible.

Keep this server on loopback. Stop it with Ctrl+C before changing credentials.
For T3's managed server, leave Server URL empty and ensure the process T3 launches
uses the intended profile and variables. A desktop app may not inherit your shell.
See [T3 setup](opencode/README.md#t3) and the [live checklist](opencode/docs/live-checklist.md).

## 7. Use Orca optionally

[Orca](https://orca.dev/docs/first-session) launches OpenCode inside a Git worktree.
In **Settings → Agents**, click **Refresh** and check that Orca detects OpenCode 2.
If needed, set **Command** to the path printed by `command -v opencode`. Review
[Agent Permissions](https://orca.dev/docs/agents/supported) and choose **Manual**
for approval prompts.

1. Click **Add project**, select the repository you want to work on and create a
   workspace. Check **Branch from** before starting.
2. For an existing personal profile, choose **OpenCode** in the launcher and select
   your connected model. For the isolated NDA pack, choose **Blank Terminal** and
   start Bash in the worktree instead.
3. In that Bash session, set `NDA_HOME` to the home from step 2, define the
   [`nda_oc` helper](#2-install-the-nda-pack) again and load the
   [provider variables](#3-configure-the-omniroute-provider). Apply your memory
   settings from step 5. The helper changes directories, so point it at the Orca
   worktree for this session rather than the demo project.

```bash
NDA_PROJECT="$(git rev-parse --show-toplevel)" &&
  nda_oc models --standalone &&
  nda_oc --standalone
```

Select `omniroute/main` with `/models` and ask `nda-orchestrator` to report the working
directory. It should match the Orca worktree. Keep the original installation
project path for rollback. Each new terminal needs its own environment.

## Existing profile with the OmniRoute v2 plugin

This alternative connects an existing profile to the gateway. It does not install
the NDA agents. Skip it for the isolated pack. Registering the same provider twice
can cause conflicting model catalogs.

1. Back up `~/.config/opencode/opencode.json` privately. Merge the
   [plugin configuration](docs/railway-staging.md#omniroute-v2-plugin) into its
   `plugins` array, preserving unrelated settings. Use
   `https://omniroute-staging-7fc631a7.up.railway.app` as the plugin's
   `options.baseURL` without `/v1`.
2. Restart OpenCode. Use `opencode auth login omniroute` or the Connect action
   and supply your OmniRoute key. Check `opencode models --standalone` for
   `omniroute/implement`.
3. Run `opencode run --standalone --model omniroute/implement 'Reply only NDA_OK'`.
   If you also use the decision plugin, check its
   [credential precedence](docs/railway-staging.md#decision-plugin-precedence).

## Troubleshooting and removal

| Symptom | Action |
| --- | --- |
| HTTP 401 or 403 | Check the key belongs to the service and staging environment. Confirm your user has access. |
| HTTP 404 on model discovery | Use exactly one `/v1` for the built-in provider. Use the root URL for the v2 plugin and OpenViking. |
| Model missing or wrong catalog | Check the profile, provider policy and gateway model IDs. Restart the server and refresh T3. |
| Go models missing inside the pack | Open your personal OpenCode profile outside the pack to use Go directly. |
| Unexpected plugin state | Check `$NDA_HOME/.config/opencode/openviking/openviking-memory.log`. A short plugin listing can miss a loaded plugin. |
| Rollback reports a modified file | Preserve your edits and compare with the staged version before retrying. Do not delete the manifest. |

Stop sessions and use the same checkout, home and project as installation.

```bash
cd "$NDA_REPO"
opencode/scripts/remove.sh --home "$NDA_HOME" --project "$NDA_PROJECT"
opencode/scripts/remove.sh --apply --home "$NDA_HOME" --project "$NDA_PROJECT"
exit
```

Removal restores the pre-apply configuration. The separately installed OpenViking
plugin, stored credentials and remote memories remain. For an upgrade, remove the
pack before updating the checkout, then repeat setup. See the
[verification report](opencode/VERIFICATION.md) for test coverage and limitations.
