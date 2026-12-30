# Set up OpenCode 2, DeepSeek Harness and OpenViking

For OpenCode 2 or manual setup, choose one path below. If you already use DeepSeek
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

> Set up path A with OpenCode 2 on this machine. Reuse my Go account, enable OpenViking recall
> and capture my prompts. Verify writes and recall without printing credentials.

> Add OpenViking to DeepSeek Harness Desktop. Keep my provider, reuse my Railway
> user key if valid and enable recall and capture without tool results. Verify
> writes and recall across sessions.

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

**Verify OpenCode 2**

Run this check in the same Bash shell that will launch the client. The CLI
command is `opencode`. This guide and the pack scripts require it to resolve
to OpenCode 2. The tested version prints `opencode v2.5.1`.

```bash
type -a opencode
opencode --version | grep -E '^(opencode )?v?2[.]'
```

If the check prints no version, stop before editing the profile. Select the
OpenCode 2 executable in PATH, run `hash -r` and repeat the check. When both
major versions are installed, check the executable used by T3 or Orca too.
For a remote server, verify the version on the server host. See the
[OpenCode 2 installation guide](https://opencode.ai/docs/).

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

The official plugin supplies recall, session capture and a bundled MCP proxy.
Check [OpenCode 2 configuration sources](https://opencode.ai/docs/config/)
in the intended profile and project. This command prints only their paths.

```bash
opencode debug config --standalone | python3 -c 'import json, sys
for source in json.load(sys.stdin):
    if source.get("path"):
        print(source["path"])'
```

Inspect the active global `opencode.json` or `opencode.jsonc`, project
overrides and local plugin directories. Reuse a compatible registration.
Resolve any duplicate plugin or direct OpenViking MCP entry before proceeding.
Keep unrelated entries intact.

Use the [memory defaults](#memory-defaults) below for new and existing
OpenCode 2 profiles. Tell the user what will reach Railway before starting
the client. Keep an explicit retrieval-only choice.

```bash
# Run only when the plugin is missing.
opencode plugin add @openviking/opencode-plugin@2026.12.25
```

**OpenCode 2 file** — `${XDG_CONFIG_HOME:-$HOME/.config}/opencode/opencode.json`
by default. The [plugin command](https://opencode.ai/docs/plugins/) registers
the package globally in the selected profile. Verify that its `plugins` array
contains the package once. The following minimal example shows the expected
result. Preserve existing entries such as OmniRoute and `nda-decision`.

```json
{
  "plugins": [
    "@openviking/opencode-plugin@2026.12.25"
  ]
}
```

Do not add a second MCP proxy. The NDA workflow agents and classifier are
installed separately. The singular `plugin` object below belongs exclusively
to OpenViking's `ovcli.conf`. It does not register plugins in OpenCode 2.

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
Expect HTTP 200. This checks authentication only.

### Memory defaults

**OpenViking file** — `~/.openviking/ovcli.conf` by default. For installation
and updates, enable automatic recall and capture. Merge only the target
client's fields under `plugin.opencode` for OpenCode 2 or `plugin.dsh` for DSH.
Keep the URL, key, other clients and unrelated settings. Apply these settings even when a secret
manager supplies credentials. Replace the old guide's capture-off default.
For an explicit retrieval-only profile, keep `autoCapture` false and skip the
write test. Recall queries still go to Railway.

**OpenCode 2 only** — merge into the OpenViking file.

```json
{
  "plugin": {
    "opencode": {
      "autoRecall": true,
      "autoCapture": true,
      "captureToolResults": false,
      "captureAssistantTurns": false
    }
  }
}
```

**DSH only** — merge into the same OpenViking file when configuring DSH.

```json
{
  "plugin": {
    "dsh": {
      "autoRecall": true,
      "autoCapture": true,
      "captureToolResults": false,
      "captureAssistantTurns": true
    }
  }
}
```

- **OpenCode 2** sends user prompts. Plugin `2026.12.25` embeds tool output in
  assistant turns even with `captureToolResults: false`. Disabling assistant
  capture also excludes replies and tool calls. The server cannot extract
  facts that appeared only in those replies.
- **DSH** sends prompts and assistant replies. It can exclude tool results
  separately. Replies may still quote sensitive material.
- Child sessions may be captured unless `skipSubagentSessions` is enabled.
  Preserve the profile's child-session policy. Keep secrets out of prompts.

Check the actual launcher, workspace overrides and DSH's `cordis.patch.yml`.
Remove obsolete overrides or align them with the selected profile. In
particular, an old `OPENVIKING_AUTO_CAPTURE=0` can override the file.
For an environment-managed OpenCode 2 profile use the following in its launcher.

```bash
export OPENVIKING_AUTO_RECALL=1
export OPENVIKING_AUTO_CAPTURE=1
export OPENVIKING_CAPTURE_TOOL_RESULTS=0
export OPENVIKING_CAPTURE_ASSISTANT_TURNS=0
```

Keep these exports local to OpenCode. Sharing them with DSH would also
exclude DSH replies. A shell export expires with that shell. For the OpenCode background service,
check each setting with `opencode service get env NAME`. Use
`opencode service unset env NAME` for stale overrides when using the file,
or `opencode service set env NAME VALUE` for persistent environment settings.
Restart the target service with `opencode service restart` or relaunch the
standalone client. For DSH, use its own block above and restart that profile.
Check that `OPENVIKING_MEMORY_ENABLED=0` is not disabling the plugin.

### Verify memory across sessions

1. Start a new session with a synthetic preference unique to this test.
   For example, “For the demo project Maple-42, I prefer dates in ISO format.”
   Use a fresh project label for each run. Do not invoke a manual memory tool.
2. Check that the matching OpenViking session has a nonzero
   `total_message_count`. Use the personal key with
   `GET /api/v1/sessions/{session_id}` and inspect counters only.
   OpenCode main sessions use `oc-<session-id>`, DSH uses `dsh-<session-id>`.
3. Compact the test session or exit the standalone OpenCode process.
   For DSH, end the session or compact it. Check that `commit_count` increases.
   A background service may keep a session open after the reply.
4. Allow extraction to finish and check `memories_extracted.total`. A commit
   can yield zero memories. In a fresh session with the same user and workspace,
   ask which date format that demo project uses without revealing the answer.
   Report capture, commit, extraction and recall separately. If any step is
   unverified, say which one. A successful health check proves none of them.

### Verify Go and the plugin

Start a fresh `opencode --standalone` session. Confirm the selected Go model in
`/models`. With permission to use the plan, submit `Reply with exactly GO_OK`.
Check the plugin log at `${XDG_CONFIG_HOME:-$HOME/.config}/opencode/openviking/openviking-memory.log`
for a new successful startup and bundled MCP registration. A short plugin list
can miss a loaded plugin. Avoid copying raw logs into chat. Verify retrieval
with an approved synthetic resource if available. Run the
[cross-session check](#verify-memory-across-sessions) in the target profile.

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
| Model ID | Choose an exact ID from the [live OmniRoute catalog](#fetch-omniroute-models) for this user. |
| OpenCode request routing | Optional. Keep `nda-orchestrator` and `omniroute/implement`. Set `NDA_MODEL_ROUTING=1` only when `ask`, `implement`, and `plan` are listed. Direct Go models are not routed. Restart OpenCode after changing the server environment. |
| OpenViking server URL | `https://openviking-staging.up.railway.app` |
| OpenViking user key | Your OpenViking user key, sent as `X-API-Key: <key>` |

For an OpenAI-compatible client, select its custom provider and paste the full
base URL above. If the client appends `/v1` itself, use the gateway root. For
`@omniroute/opencode-plugin-v2`, set `options.baseURL` to
`https://omniroute-staging-7fc631a7.up.railway.app`, connect OmniRoute and select
a model from the live picker. Register the provider only once. See the
[OpenCode 2 plugin configuration](docs/railway-staging.md#omniroute-v2-plugin).

Configure memory separately in a client that supports OpenViking. Use the server
root without `/v1`. An OpenAI-compatible chat connection alone does not enable
memory. See [OpenViking credentials](#configure-openviking) for the client file.
For OpenCode 2 or DSH, apply the [memory defaults](#memory-defaults) and
[verify capture and recall](#verify-memory-across-sessions).

### Fetch OmniRoute models

Fetch the catalog on setup, on update and when the gateway, user key or
available models change. Use the same gateway and personal key as the target
client. Keep an existing selection if it is still available. Never substitute
a built-in list or automatically pick the first result.

**OpenCode 2 with the OmniRoute v2 plugin.** Connect the key in OpenCode.
Run this in the target profile to list the models published by the plugin.
The key can stay in the credential store.

```bash
opencode models --standalone | grep '^omniroute/'
```

Open `/models` in that profile and select the full `omniroute/<id>` shown.
For T3, refresh provider status and reopen the project picker. If the server
uses a different profile, check its picker too. The isolated NDA pack exposes
only its local aliases. Use the gateway query below to populate those aliases.

**Direct gateway query for OpenCode 2, DSH and other clients.** This Bash
example uses Python 3 and prints one distinct `data[].id` per line. It reads
`OMNIROUTE_API_KEY` from the environment or prompts privately in a terminal.
Verify the endpoint before providing a key. The base URL includes `/v1` once.

```bash
set +x
export OMNIROUTE_BASE_URL=https://omniroute-staging-7fc631a7.up.railway.app/v1
python3 - <<'PYMODELS'
import getpass, json, os, sys, urllib.error, urllib.request, warnings

warnings.simplefilter("error", getpass.GetPassWarning)
base = os.environ["OMNIROUTE_BASE_URL"].rstrip("/")
key = os.getenv("OMNIROUTE_API_KEY") or getpass.getpass("OmniRoute user key: ")
if not key.strip():
    sys.exit("Missing OmniRoute key")
request = urllib.request.Request(base + "/models", headers={"Authorization": "Bearer " + key.strip()})
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None
try:
    with urllib.request.build_opener(NoRedirect).open(request, timeout=20) as response:
        catalog = json.load(response)
except urllib.error.HTTPError as exc:
    sys.exit(f"OmniRoute catalog returned HTTP {exc.code}")
except (OSError, ValueError):
    sys.exit("Cannot read the OmniRoute catalog. Check the URL and gateway.")
rows = catalog.get("data") if isinstance(catalog, dict) else None
if not isinstance(rows, list):
    sys.exit("Expected a data array from OmniRoute")
ids = {row["id"] for row in rows if isinstance(row, dict)
       and isinstance(row.get("id"), str) and row["id"].strip()}
if not ids:
    sys.exit("No model IDs returned. Check this key's access.")
for model_id in sorted(ids):
    print(model_id)
PYMODELS
```

- **Gateway or DSH provider configuration** — copy the raw ID exactly,
  including any slashes. For DSH profiles with explicit model entries,
  [sync the selected IDs](dsh/README.md#sync-omniroute-models) before
  reopening the picker. Keep the coding provider if only using OmniRoute
  for classification.
- **OpenCode pack** — map the chosen raw IDs to the three
  [pack roles](opencode/README.md#models). Set all three before starting the
  server. Multiple roles may use the same ID.
- **Optional routing** — check that the gateway and the client both expose
  the required routes before enabling them. If a route is missing, leave
  routing off and use a verified manual choice. Direct Go uses its own catalog.

For HTTP 401 or 403, check credentials and access. For 404, check the URL
suffix. On failure or an empty list, preserve the existing configuration
and report the error. A listing alone does not prove inference works.

### Check OpenViking separately

If using a key in the environment, run this independent check. Expect HTTP
200. Verify memory separately with the [session test](#verify-memory-across-sessions).

```bash
set +x
export OPENVIKING_URL=https://openviking-staging.up.railway.app
printf 'X-API-Key: %s\n' "${OPENVIKING_API_KEY:?Missing OpenViking key}" |
  curl -sS -o /dev/null -w 'OpenViking %{http_code}\n' -H @- "$OPENVIKING_URL/api/v1/fs/ls?uri=viking://"
```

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
3. Explain that Railway receives prompts and replies. Apply the
   [DSH memory defaults](#memory-defaults) to `plugin.dsh` for new installations
   and updates. Keep `autoRecall` and `autoCapture` enabled and
   `captureToolResults` disabled. Preserve an explicit retrieval-only choice.
   Restart DSH after configuration.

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
Run the [cross-session check](#verify-memory-across-sessions) for the selected profile.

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
5. For OmniRoute coding models, [fetch the catalog](#fetch-omniroute-models)
   and refresh DSH before selecting a model. Routing is optional. To route eligible `omniroute/implement`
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
