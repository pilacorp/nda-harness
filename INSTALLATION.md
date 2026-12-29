# Set up OpenCode, DeepSeek Harness and OpenViking

For OpenCode or manual setup, choose one path below. If you already use DeepSeek
Harness, go directly to [OpenViking for DSH](#openviking-for-dsh) or
[NDA Harness for DSH](#nda-harness-for-dsh).

| User request | What to set up | Access needed |
| --- | --- | --- |
| [A. OpenCode Go with OpenViking](#a-opencode-go-with-openviking) | OpenCode 2, Go account, official OpenViking plugin and [NDA Harness pack](#install-the-nda-harness-pack-for-opencode) | Go subscription and a personal OpenViking key |
| [B. Manual connection](#b-manual-connection) | Give the user the two Railway endpoints and settings for their own client | Personal OmniRoute and OpenViking keys |

Go is an [OpenCode subscription](https://opencode.ai/docs/console/go/). It supplies
the coding model in A. OmniRoute supplies the coding model in B. Both paths can use
the same OpenViking server. No local Redis, database or OpenViking server is needed.

Example requests for an agent:

> Set up path A on this machine. Reuse my Go account, enable OpenViking retrieval
> and leave automatic capture off. Verify the setup without printing credentials.

> Add OpenViking to DeepSeek Harness Desktop. Keep my provider, reuse my Railway
> user key if valid and leave automatic capture off. Verify the plugin loads.

> Give me path B endpoints and authentication fields only. Leave my machine unchanged.

## Instructions for the setup agent

1. Infer the client and path from the request. For DSH, follow only the DSH
   section and the shared credential checks. Preserve the current model provider.
   For B, provide settings only unless asked to configure or verify the client.
2. For A or DSH, perform the setup yourself. Check the target OS, CLI version, profile
   and existing connections first. Reuse working settings. Ask the user only for
   missing decisions, private input or interactive sign-in. Never buy a plan.
3. Keep secrets in the user's credential store or a private file. Use a secure
   input channel. Never request a key in chat, display its value, print the whole
   config or run `opencode auth export`. Never substitute an admin key.
4. Before changing files, back up only the affected files outside Git with
   owner-only access. Record which files were absent. Preserve unrelated plugins,
   model choices, credentials and settings. Do not restart other active sessions.
5. Finish with the [verification report](#verification-and-rollback). If one
   credential is missing, complete independent steps and name the remaining check.

## A. OpenCode Go with OpenViking

### Check the profile and install OpenCode

Run in the target user's terminal. Examples use Bash on macOS, Linux or WSL.
Use the same environment for installation, authentication and launch.

```bash
command -v opencode && opencode --version
node --version
python3 --version
```

Use OpenCode 2.x (tested CLI version 2.5.1), Node.js 18+ for the plugin and Python
3 for the check below. Install missing prerequisites with the user's package
manager. If OpenCode 2 is already available, skip the install. Otherwise choose
**one** [official installation method](https://opencode.ai/docs/).

```bash
# macOS with Homebrew
brew install anomalyco/tap/opencode-v2
```

```bash
# Alternatively, with npm
npm install -g @opencode/cli
```

Run `opencode --version` again. If it still shows v1, check `type -a opencode`
and resolve the executable path before proceeding.

**Check for an existing NDA profile.** The repository's
[standard pack](opencode/README.md#setup-diagnose-remove) restricts providers to
OmniRoute and pins its agents to OmniRoute aliases. Do not apply its default
`setup.sh` to a direct Go profile or remove an existing provider restriction.
Use a separate personal profile outside any restricted project. Only proceed
with Go in a workspace where direct provider access is permitted.

For a separate profile, start a new Bash session and run this block before all
remaining A steps. Use this isolated profile for the NDA pack. Repeat
the same block in future terminals to reopen the separate profile.

```bash
umask 077
export NDA_GO_HOME="${NDA_GO_HOME:-$HOME/.local/share/nda-go-home}"
mkdir -p "$NDA_GO_HOME"
export HOME="$NDA_GO_HOME"
export XDG_CONFIG_HOME="$HOME/.config" XDG_DATA_HOME="$HOME/.local/share"
export XDG_CACHE_HOME="$HOME/.cache" XDG_STATE_HOME="$HOME/.local/state"
cd "$HOME"
```

Check for inherited config overrides, including `OPENCODE_CONFIG`,
`OPENCODE_CONFIG_DIR` and `OPENVIKING_CLI_CONFIG_FILE`. Resolve conflicting
paths in this shell before writing. Use `--standalone` for interactive sessions
and checks so they do not attach to a different background service.

### Connect Go

1. Run `opencode --standalone`. If the intended Go model is already available
   in `/models`, reuse it.
2. Otherwise open `/connect`, select **OpenCode** and let the user complete
   browser sign-in with the workspace that has Go access. Check their
   [Go subscription](https://opencode.ai/docs/console/go/) if no Go models appear.
3. Use `/models` to select an included Go model. Record its exact full ID for
   verification. Do not assume a free model or OmniRoute combo is a Go model.
   Exit this session before changing plugins.

### Install the OpenViking integration

The official plugin supplies recall, session capture and a bundled MCP proxy
for search and memory tools. It requires no separate MCP registration. Check
the active `opencode.json` under `${XDG_CONFIG_HOME:-$HOME/.config}/opencode`,
the local plugins directory and project overrides. Reuse a compatible installation.
If a direct OpenViking MCP entry or a second copy exists, resolve the duplicate
before enabling it. Keep unrelated entries intact.

**Capture can send prompts, replies, tool results and child sessions to staging.**
Start with capture off. Explain this scope and obtain the user's choice before
enabling capture. Keep it off if the user only wants retrieval.

```bash
export OPENVIKING_AUTO_CAPTURE=0
# Run only when the plugin is missing.
opencode plugin add @openviking/opencode-plugin@2026.12.25
```

Check that the v2 `plugins` array contains the package once. The CLI adds it to
the selected profile. Do not paste a second entry, install another MCP proxy or
replace the whole config. The package alone does not install the NDA workflow
agents or the OmniRoute classifier.

### Configure OpenViking

Use `~/.openviking/ovcli.conf` in the selected profile. Other clients with the
same home may share it. Check for URL and credential overrides before changing
the file, especially `OPENVIKING_URL`, `OPENVIKING_BASE_URL`,
`OPENVIKING_API_KEY` and `OPENVIKING_BEARER_TOKEN`. See
[credential precedence](docs/railway-staging.md#openviking-precedence).
Never send an existing key to a different host without confirming it belongs there.

If a verified secret manager already supplies the matching URL and key, skip
the file write. Otherwise merge these fields, preserving existing settings.
The following block runs in a local interactive terminal. It prompts without
echoing the key. Leave the prompt empty only to reuse a key for the same URL.

```bash
python3 - <<'PY'
import getpass, json, os, tempfile, warnings
warnings.simplefilter("error", getpass.GetPassWarning)
from pathlib import Path

url = "https://openviking-staging.up.railway.app"
path = Path.home() / ".openviking" / "ovcli.conf"
if path.is_symlink():
    raise SystemExit("Check the linked config location before editing")
path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
data = json.loads(path.read_text()) if path.exists() else {}
key = getpass.getpass("OpenViking user key: ").strip()
if not key and data.get("url") == url:
    key = data.get("api_key", "")
if not key or key.startswith("ovrk_"):
    raise SystemExit("A personal OpenViking user key is required")
data.update(url=url, api_key=key)
with tempfile.NamedTemporaryFile("w", dir=path.parent, delete=False) as f:
    json.dump(data, f, indent=2)
    f.write("\n")
os.replace(f.name, path)
PY
```

If the agent has no interactive terminal, use its secure input mechanism and
merge the fields privately instead. Skip the prompt when the matching key already
passes the check below. The file is created with mode `0600`. Keep it outside Git. Validate file-based
access without printing the key or listing any private resources.

```bash
python3 - <<'PY'
import json, urllib.request
from pathlib import Path

cfg = json.loads((Path.home() / ".openviking/ovcli.conf").read_text())
base = "https://openviking-staging.up.railway.app"
if cfg["url"] != base:
    raise SystemExit("Unexpected server URL")
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None
req = urllib.request.Request(base + "/api/v1/fs/ls?uri=viking://",
                             headers={"X-API-Key": cfg["api_key"]})
with urllib.request.build_opener(NoRedirect).open(req, timeout=15) as response:
    print("OpenViking", response.status)
PY
```

For environment credentials, use the OpenViking curl check in B instead.
Expect HTTP 200. After explicit opt-in, set `OPENVIKING_AUTO_CAPTURE=1`
in the launcher. Otherwise persist `OPENVIKING_AUTO_CAPTURE=0` in that
profile's launcher for every session, including desktop launches. A shell export
alone expires when that shell closes.

### Verify Go and the plugin

Start a fresh `opencode --standalone` session. Confirm the selected Go model in
`/models`. With permission to use the plan, submit `Reply with exactly GO_OK`.
Check the plugin log at `${XDG_CONFIG_HOME:-$HOME/.config}/opencode/openviking/openviking-memory.log`
for a new successful startup and bundled MCP registration. A short plugin list
can miss a loaded plugin. Avoid copying raw logs into chat. Verify retrieval
with an approved synthetic resource if available. Record untested checks honestly.

### Install the NDA Harness pack for OpenCode

Complete this step **before launching T3 Code or Orca**. The pack adds
`nda-orchestrator`, four specialist agents, the `/develop`, `/review` and
`/verify` commands, skills and the local `nda-decision` plugin. Keep the
OpenViking installation and capture choice from the previous steps.

Use the [separate Go home](#check-the-profile-and-install-opencode) from the
start of path A. If you used your regular home, create the separate profile
and connect Go and OpenViking there first. Run the commands in that shell.
Use an existing trusted checkout of this repository, or clone it once:

```bash
git clone --branch dev https://github.com/pilacorp/nda-harness.git
cd nda-harness
```

The default pack targets OmniRoute. For direct Go, prepare a temporary copy
that allows only OpenCode Go and uses the selected model for all roles.
This leaves the checkout and
existing profile policies intact. Use the full ID shown by the CLI, including
the provider prefix. Stop if the intended model is unavailable.

```bash
opencode models --standalone | grep '^opencode-go/'
```

Set `NDA_GO_MODEL` to the exact selected ID. For an interactive Bash session:

```bash
read -rp 'Full Go model ID: ' NDA_GO_MODEL
export NDA_GO_MODEL
```

Run the following block from the checkout root. The temporary copy is an
installation recipe for this profile. Keep it until setup succeeds.

```bash
NDA_STAGE="$(mktemp -d)"
export NDA_STAGE
python3 - <<'PY'
import json, os, re, shutil, subprocess
from pathlib import Path

home = Path(os.environ["NDA_GO_HOME"]).resolve()
if home != Path.home().resolve() or (home / ".config") != Path(os.environ["XDG_CONFIG_HOME"]).resolve():
    raise SystemExit("Reopen the isolated Go profile first")
model = os.environ["NDA_GO_MODEL"]
catalog = subprocess.check_output(["opencode", "models", "--standalone"], text=True)
if not re.fullmatch(r"opencode-go/[A-Za-z0-9._:-]+", model) or model not in catalog.splitlines():
    raise SystemExit("Select an available Go model first")
pack = Path(os.environ["NDA_STAGE"]) / "opencode"
shutil.copytree("opencode", pack)
template = pack / "templates/opencode.jsonc"
cfg = json.loads(template.read_text())
del cfg["providers"]
for rule in cfg["policies"]:
    if rule == {"action": "provider.use", "resource": "omniroute", "effect": "allow"}:
        rule["resource"] = "opencode-go"
cfg["model"] = model
for agent in cfg["agents"].values():
    agent["model"] = model
template.write_text(json.dumps(cfg, indent=2) + "\n")
for path in (pack / "agents").glob("nda-*.md"):
    text, count = re.subn(r"^model: omniroute/(main|specialist)$", "model: " + model,
                          path.read_text(), flags=re.MULTILINE)
    if count != 1:
        raise SystemExit(f"Check the model binding in {path.name}")
    path.write_text(text)
PY
```

Only after the copy succeeds, preview the destination. Check that it points
to the isolated home. Keep the same working directory for verification and
removal. Skip installation if the same pack is already staged and verified.

```bash
bash "$NDA_STAGE/opencode/scripts/setup.sh" --home "$NDA_GO_HOME"
```

Apply the pack once. In a Go-only session, keep the OmniRoute classifier off
with `NDA_DECISION_ENABLED=0` in each launcher. The numbered-write guard
remains active. The development skill provides workflow guidance.

```bash
export NDA_DECISION_ENABLED=0
export NDA_MODEL_ROUTING=0
bash "$NDA_STAGE/opencode/scripts/setup.sh" --apply --home "$NDA_GO_HOME"
opencode debug agents --standalone
```

Confirm that the output includes `nda-orchestrator`, `nda-spec-author`,
`nda-explorer`, `nda-developer` and `nda-reviewer`. Start
`opencode --standalone` and check the selected Go model and NDA commands.
If a different model is active, check existing settings before continuing.
With permission to use the plan, verify a short request:

```bash
opencode run --standalone --agent nda-orchestrator --model "$NDA_GO_MODEL" \
  'Do not use tools. Reply with exactly NDA_OK.'
```

After verification, discard only the temporary copy. To uninstall later,
run `bash opencode/scripts/remove.sh --apply --home "$NDA_GO_HOME"` from the
same checkout revision. This restores the pre-pack configuration, including
the separately installed OpenViking plugin.

### T3 Code

Run `opencode serve --hostname 127.0.0.1 --port 4096` from the configured shell.
In **Settings → Providers**, enable OpenCode, set Server URL to
`http://127.0.0.1:4096`, refresh provider status and select the same Go model and `nda-orchestrator`.
Keep the server on loopback. Stop it with Ctrl+C when finished.

### Orca

In [Orca](https://orca.dev/docs/first-session), add the repository and select
the worktree. Use **Settings → Agents → Refresh** to detect OpenCode. For a
separate profile, choose **Blank Terminal**, restore the profile and capture
settings, export `NDA_DECISION_ENABLED=0` and `NDA_MODEL_ROUTING=0`, return to the worktree and start `opencode --standalone`. Confirm the
working directory and selected model. For a personal profile, the OpenCode
launcher can be used if it inherits the same settings.

## B. Manual connection

Copy these **Railway Singapore staging** settings into the client. No installation
script or repository clone is required for this path.

| Client field | Value |
| --- | --- |
| OmniRoute OpenAI-compatible base URL | `https://omniroute-staging-7fc631a7.up.railway.app/v1` |
| OmniRoute API key | Your OmniRoute user key, sent as `Authorization: Bearer <key>` |
| Model ID | `implement` if listed for your key in `GET /v1/models` |
| OpenCode request routing | Optional. Keep `nda-orchestrator` and `omniroute/implement`. Set `NDA_MODEL_ROUTING=1` only when `ask`, `implement`, and `plan` are listed. Direct Go models are not routed. Restart OpenCode after changing the server environment. |
| OpenViking server URL | `https://openviking-staging.up.railway.app` |
| OpenViking user key | Your OpenViking user key, sent as `X-API-Key: <key>` |

For an OpenAI-compatible client, select its custom provider and paste the full
base URL above. If the client appends `/v1` itself, use the gateway root. For
`@omniroute/opencode-plugin-v2`, set `options.baseURL` to
`https://omniroute-staging-7fc631a7.up.railway.app`, connect OmniRoute and select
`omniroute/implement`. Register the provider only once.

Configure memory separately in a client that supports OpenViking. Use the server
root without `/v1`. An OpenAI-compatible chat connection alone does not enable
memory. See [OpenViking credentials](#configure-openviking) for the client file.

If the client reads environment variables, the non-secret values are:

```bash
export OMNIROUTE_BASE_URL=https://omniroute-staging-7fc631a7.up.railway.app/v1
export OPENVIKING_URL=https://openviking-staging.up.railway.app
```

Supply `OMNIROUTE_API_KEY` and `OPENVIKING_API_KEY` separately. With authorized
keys already in the environment, run these read-only checks in Bash with tracing off.

```bash
set +x
printf 'Authorization: Bearer %s\n' "${OMNIROUTE_API_KEY:?Missing OmniRoute key}" |
  curl -sS -o /dev/null -w 'OmniRoute %{http_code}\n' -H @- "$OMNIROUTE_BASE_URL/models"
printf 'X-API-Key: %s\n' "${OPENVIKING_API_KEY:?Missing OpenViking key}" |
  curl -sS -o /dev/null -w 'OpenViking %{http_code}\n' -H @- "$OPENVIKING_URL/api/v1/fs/ls?uri=viking://"
```

Expect two HTTP 200 responses. A 401 indicates missing or rejected credentials.
For 403, check account permissions. For 404, check the URL suffix. A successful
listing does not prove inference or memory capture. See the
[staging reference](docs/railway-staging.md) for provider examples and rollback.
**Stop here for manual setup.**

## OpenViking for DSH

Use the [official DeepSeek Harness integration](https://docs.openviking.ai/en/agents/dsh)
to add context retrieval, session memory and MCP tools to an existing DSH client.
This installs the upstream plugin only. Keep the current model provider. You do
not need OpenCode Go, the NDA OpenCode pack or an extra OpenViking MCP server.

### Prepare the DSH profile

1. Identify the running client. Desktop uses the reserved `desktop` profile. The
   CLI normally uses `web`. Install in the profile the user actually runs.
   Check [package compatibility](https://www.npmjs.com/package/@openviking/dsh-memory-plugin/v/1.0.13)
   before installing version `1.0.13` (DSH `>=0.1.7-rc.2`, below 1.0).
2. Use the DSH user's normal home. Exit any isolated Go shell first. Follow
   [Configure OpenViking](#configure-openviking) for the credential file and
   authenticated HTTP check only. Reuse the existing user key if it works with
   `https://openviking-staging.up.railway.app`. On Windows the file is
   `%USERPROFILE%\.openviking\ovcli.conf`. Do not overwrite other clients' settings.
3. Before loading the plugin, explain that session turns can be sent to Railway.
   Unless the user opts into capture, merge this fragment into the existing
   `ovcli.conf`, preserving the URL, key and other plugin settings. Check for
   overrides in the launch environment and the profile's `cordis.patch.yml`.

```json
{
  "plugin": {
    "dsh": {
      "autoCapture": false
    }
  }
}
```

For opt-in capture, set `plugin.dsh.autoCapture` to `true` and restart DSH.
Retrieval still sends queries to the server when automatic capture is off.

### Desktop on macOS or Windows

Open Desktop once to create the profile. In **Plugins**, check for
`@openviking/dsh-memory-plugin`. If absent, choose **Add plugin**, enter that
package name and select **Install**. Enable it if necessary. The UI installs the
registry version, so record the installed version.

On macOS an agent can use the bundled launcher instead. Save active work, quit
Desktop completely with Cmd+Q and run the following from a fresh terminal.
Adjust the app path if installed under `~/Applications`.

```bash
DSH_DESKTOP="/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh"
"$DSH_DESKTOP" --version
"$DSH_DESKTOP" plugin --profile desktop ls
```

Only if the plugin is missing, run:

```bash
"$DSH_DESKTOP" plugin --profile desktop add @openviking/dsh-memory-plugin@1.0.13
"$DSH_DESKTOP" plugin --profile desktop ls
```

Reopen Desktop. The npm CLI cannot manage the reserved Desktop profile.
Do not run `--dump-config` for Desktop.

### CLI or web profile

Check the CLI, its supported Node.js version and pnpm on `PATH`. For DSH
`0.2.1-rc.2` and later in the supported range, use Node.js 24.9 or newer.
Replace `web` with the selected CLI profile if needed.

```bash
dsh --version
node --version
pnpm --version
DSH_PROFILE=web
dsh plugin --profile "$DSH_PROFILE" ls
```

Only if absent, install the package. Restart the affected DSH process afterwards.

```bash
dsh plugin --profile "$DSH_PROFILE" add @openviking/dsh-memory-plugin@1.0.13
dsh plugin --profile "$DSH_PROFILE" ls
```

### Verify or remove the DSH plugin

Start a fresh session in the selected profile. Run the bundled
`ov-memory-doctor` skill and check the server, authentication, recall and effective
capture setting. Keep diagnostics private. Confirm retrieval with a known
non-sensitive resource. Package listing alone only confirms installation.
If capture is enabled, test cross-session recall with synthetic content.

To roll back, remove only a plugin installed during this setup. Choose the
matching method for the affected profile.

- **Desktop UI:** Disable or uninstall the plugin on the Plugins page.
- **macOS launcher:** Quit Desktop and run
  `"$DSH_DESKTOP" plugin --profile desktop rm @openviking/dsh-memory-plugin`.
- **CLI:** Run `dsh plugin --profile "$DSH_PROFILE" rm @openviking/dsh-memory-plugin`.

Restore only the settings changed for DSH. Keep shared credentials used by other
clients. Restart the affected client and confirm its model provider is unchanged.

## NDA Harness for DSH

The [DSH plugin](dsh/README.md) adds the NDA workflow to a DSH 0.4.0-rc.1 profile.
It keeps the current model provider unless model routing is opted in, and does not
install OpenViking.

1. Use a trusted checkout of this repository. Check `node --version`; DSH
   0.4.0-rc.1 needs Node.js 24.22.3 or newer.
2. Build the archive from the checkout root: `node dsh/scripts/build.mjs`.
3. Pick the profile the user runs.
   - CLI: `dsh --version` and `pnpm --version`, then
     `node dsh/scripts/profile.mjs install --profile web`.
   - Desktop on macOS: quit Desktop and run
     `node dsh/scripts/profile.mjs install --profile desktop --dsh "/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh"`.
4. For remote classification, supply `OMNIROUTE_BASE_URL` and `OMNIROUTE_API_KEY`
   in the launch environment or `$DSH_HOME/.env`. Without them the plugin uses its
   local fallback. That classifier URL is separate from the coding-model provider.
5. Optional model routing is off by default. To route eligible `omniroute/implement`
   tasks to `ask` / `implement` / `plan`, set `NDA_MODEL_ROUTING=1` or
   `modelRouting: true` on the `nda-harness` row, and confirm those aliases publish
   a positive context window. `NDA_MODEL_ROUTING=0` forces routing off. Manual
   models stay unchanged. This does not install Desktop or change provider URLs.
6. Run `node dsh/scripts/profile.mjs diagnose --profile <profile>` with the same
   `--dsh` option. Expect `installed` and `enabled` to be `true`.
7. Start a new session with the standard preset and confirm `/develop`, `/review`
   and `/verify` are available. To disable routing later, set `NDA_MODEL_ROUTING=0`
   and restart DSH.

For a lighter coding preset on macOS, use the optional
[NDA Lite patch](dsh/examples/nda-lite.patch.yml). Quit DSH, back up the profile's
`cordis.patch.yml` and merge the example by row ID. Update existing rows in place
and insert `preset-nda-lite` only once. Restart DSH and open a new session.
Independent `nda_delegate` calls in one response can run in parallel. Keep writes
to shared files sequential.

To roll back, restore the previous preset settings before running
`node dsh/scripts/profile.mjs remove --profile <profile>`.

## Verification and rollback

Report the path chosen, profile location, CLI and plugin versions, selected model,
server URLs, capture setting, checks passed and any remaining user action. Never
include credentials. Distinguish a successful health check from authenticated access,
model output and cross-session recall.

To undo changes, stop only the affected session, restore the backed-up files and
previous launcher variables, and remove only entries created during this setup.
For a separate profile, exit its shell to return to the original environment.
Client rollback does not delete remote data.
