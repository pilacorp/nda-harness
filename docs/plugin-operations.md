# Plugin operations and development reference

For normal installation, use [Add marketplace and install plugin](../INSTALLATION.md).
This reference covers migration, project setup, recovery, and contributor builds.
The current target is Apple Silicon macOS with Python 3.9+ and Git on the client PATH.

## One-time migration from an upload or local plugin

1. Inventory NDA Harness in this client's native plugin and MCP lists. Record the
   old source/identity, version and active hooks. An uploaded/account-synced plugin,
   `nda-harness@nda-harness-local` and `nda-harness@nda-harness-internal` can be
   different identities even when their display names match.
2. Disable the old identity in that client before enabling the new one. Prefer
   reversible native Disable. Claude supports `claude plugin disable <old-id>`.
   Codex CLI 0.133.0 has no plugin-disable command: use the Desktop control when
   available, or its native `codex plugin remove <old-id>` for a local identity
   when removal is required. Uploaded/account-synced entries use their native
   management surface. Cursor local installs use Customize → Plugins controls;
   if removal is required, preserve the old local directory outside plugin
   discovery for recovery. Never leave both copies active or disable other clients.
3. Follow the matching marketplace steps in [the installation guide](../INSTALLATION.md). Start a new session and
   trust reviewed hooks. Confirm one NDA Harness activation and one set of its
   MCP servers. Do not hand-edit caches or copy OAuth credentials. A new identity
   can require the user's native authentication action; continuity is not promised.
4. Preserve every project's `.nda-harness/config.json`, `.nda-harness/profile.json`, test command and bank
   identity. Run **nda-verify** in each active clone after an upgrade. If an old
   package cache was removed, protection is pending and commits must stay blocked.
   Run **nda-setup** from the newly installed package to rebind the existing hook
   wrapper; it reuses the project configuration and preserves prior hooks. Verify
   again and exercise the configured tests before claiming protection restored.

This is a one-time identity migration. Later marketplace version upgrades use the
native update commands without routine uninstall/reinstall.

If fetch/import/validation fails, keep the current working installation and
report the error. Do not remove it just to retry. Native failure recovery varies;
only local Git fetch-failure behavior has been tested. For a bad release, an
administrator prepares a reviewed revert on `dev`, regenerates packages at a new
verified version and merges it. Users refresh/update normally and verify the
loaded version and project protection. Do not force-reset a shared branch or
manually patch client caches.

## Generate the stored packages and catalogs

The checkout stores `packages/nda-harness-codex`, `packages/nda-harness-cursor`
and `packages/nda-harness-claude`. The root catalogs are
`.agents/plugins/marketplace.json`, `.cursor-plugin/marketplace.json` and
`.claude-plugin/marketplace.json`. Each exposes only its corresponding package.
The shared version is `RELEASE_VERSION` in `scripts/nda_harness/plugin_build.py`.
For each release, change it once, regenerate and review/commit all three packages
and catalogs together before merging into `dev`:

```sh
rtk proxy env PYTHONPATH=scripts python3 -m nda_harness.plugin_build --publish-committed
rtk proxy python3 -m unittest discover -s tests
```

Generation validates routing and package identity/version before replacing
stored outputs. Publishing twice produces identical content and executable modes.
A one-off directory package still uses `--client` and a **new** `--output`
directory; existing output files are preserved:

```sh
rtk proxy env PYTHONPATH=scripts python3 -m nda_harness.plugin_build --client claude --output /tmp/nda-harness-claude
```

Packages include the same canonical engine/assets, complete specialist and pinned Superpowers
skills, licenses and provenance. Builds fetch nothing. A release hash manifest
covers packaged files. Runtime needs neither the source checkout nor a global CLI.

NDA Hindsight is the packaged memory provider. A package built without an override
uses this host:

- MCP: `https://hindsight-api.pila.vn/mcp/`
- OAuth: `https://hindsight-api.pila.vn`
- REST: `https://hindsight-api.pila.vn`

The client connects to the MCP URL and discovers OAuth on that host. No token or
auth header is packaged. `--hindsight-mcp-url` still overrides the MCP URL for a
one-off package. It must be HTTPS with exact `/mcp/`, no userinfo/query/fragment.

Local development Hindsight only:

```sh
PYTHONPATH=scripts python3 -m nda_harness.plugin_build --client cursor \
  --output /tmp/nda-harness-cursor-local \
  --hindsight-mcp-url http://127.0.0.1:8891/mcp/ --local-test
```

This exception permits HTTP loopback only. No provider settings, tokens or static
auth headers enter the package.

## Build a ZIP for Codex Upload plugin archive

Run from the repository root, choosing a new semantic version for each release:

```sh
PYTHONPATH=scripts python3 -m nda_harness.plugin_build --client codex \
  --archive --version 0.0.16 --output dist/nda-harness-codex-0.0.16.zip
```

Select the ZIP in **Upload plugin archive**. The command preserves existing
output files; move an earlier ZIP aside before rebuilding to the same path.
Use `--version` with directory builds too when releasing another client.

This builds fresh sources rather than zipping a potentially edited package.
It includes hidden manifest directories, all runtime dependencies and licenses,
and explicit Unix file types and executable permissions. ZIP timestamps and
entry ordering are fixed. The original Superpowers source stays in its pinned
tarball alongside its license, provenance, and startup handlers, so its own
plugin manifests do not become additional plugin roots. Active skills remain
under `skills/`. `release.json` is generated after packaging and checked against
every archived file; never edit the manifest or delete dependencies afterward.
The Codex ZIP excludes `.agents/plugins/marketplace.json`: hosted upload expects
one plugin, while the directory build keeps the catalog for local installation.
The manifest explicitly supplies `interface.category`, `capabilities`, and
`defaultPrompt` for the hosted importer.

The previously rejected ZIP omitted 241 hashed vendor files (including the
tomlkit wheel), changed the manifest without updating its hash, and omitted Unix
file type bits. Extracting that ZIP fails the harness integrity check. The builder
also now emits the required Codex author and long description itself.

The hosted upload dialog hides server rejection details behind “Couldn't add
plugin. Try again.” On 2026-10-19, browser Network inspection of
`POST /backend-api/public/plugins/workspace` exposed successive HTTP 400 errors:

- Missing category: `interface.category` must not be empty when provided.
- Missing capabilities: `interface.capabilities` must be a list of strings.
- Included marketplace catalog: `Expected a single plugin archive`.

An inert probe with explicit listing metadata uploaded successfully. The full
0.0.2 archive then uploaded successfully after excluding the marketplace catalog;
its cloud plugin page showed all 26 skills and both MCP servers. The tested
archive is `dist/nda-harness-codex.zip`. This verifies hosted import, not installation
or hook execution. For future generic errors, inspect the failing request's status
and Response body without sharing request headers, cookies, tokens, or signed URLs.
This archive retains the full Desktop hooks and remote MCP configuration.
Public-directory **Skills only** submissions have separate restrictions; see
[OpenAI's submission rules](https://developers.openai.com/plugins/deploy/submission-errors).
Use the local marketplace installation below if hosted upload is unavailable.

## Local development installation

These standalone development directories use `nda-harness-local`; the repository
marketplaces in [the installation guide](../INSTALLATION.md) use `nda-harness-internal`. Choose one active identity per client.

**Codex Desktop:** use `packages/nda-harness-codex`. Its
`.agents/plugins/marketplace.json` declares AVAILABLE installation and **ON_USE**
authentication; installation does not require Hindsight login. The manifest is
`.codex-plugin/plugin.json`, MCP is `.mcp.json`, and hooks are `hooks/hooks.json`.
Trust reviewed hooks using native client controls; changed commands may require
trust again. Package installation does not prove Desktop hook execution.

The tested Desktop distribution exposes this native registration helper:

```sh
"/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex" plugin marketplace add /absolute/package/path --json
"/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex" plugin add nda-harness@nda-harness-local --json
```

The path depends on the distribution. Use the installed Desktop runtime; do not
assume parity with an unrelated CLI. Exact Desktop detail UI/trust checks remain
separate from runtime registration evidence.

**Cursor IDE:** for development, copy `packages/nda-harness-cursor` to
`~/.cursor/plugins/local/nda-harness`, then **Developer: Reload Window**.
Use a real directory, not an external symlink. Preserve existing plugins; reconcile
an existing target instead of replacing it blindly. Organization policy may disable
local plugin imports. Confirm discovery under Customize → Plugins. Native paths:
`.cursor-plugin/plugin.json`, `mcp.json`, `hooks/hooks.json`, and the always-applied
`rules/nda-harness.mdc`.

**Claude Code Desktop:** `packages/nda-harness-claude` is both the plugin and a local
marketplace. `.claude-plugin/plugin.json` names the plugin and does not repeat
`hooks` or `mcpServers`, because Claude Code also loads `hooks/hooks.json` and
`.mcp.json`. `.claude-plugin/marketplace.json` lists source `.`. Hooks are
`SessionStart`, `UserPromptSubmit`, and `PreCompact`, and commands expand
`${CLAUDE_PLUGIN_ROOT}`. There is no always-applied rule file and no plugin-root
`CLAUDE.md`; those events carry the readiness instructions.

Register it with the Claude Code plugin store shared by the Desktop Code tab:

```sh
claude plugin marketplace add /absolute/release/nda-harness-claude
claude plugin install nda-harness@nda-harness-local
```

In a local Desktop Code session, open the same plugins with `+` → Plugins.
Trust reviewed hooks in the client. Package installation does not prove Desktop
hook execution. Hindsight authentication is the native MCP action in `/mcp` or
the Desktop plugin/MCP row. Record the label that client shows. Do not invent an
Authenticate button. Installation does not open a login browser.

## Skill selection key

After the plugin is loaded, run `selection-setup` in a local terminal and enter the personal OpenRouter key. The terminal prints `OpenRouter key saved.` It does not print JSON. That key is only for Jev skill selection and stays in `~/.nda-harness/skill-selection/openrouter-key`. Run `selection-migrate` once if an older Keychain item remains. See [skill selection](skill-selection.md).

## First trusted session and project setup

The plugin is available in every project with no client or scope menu. Trusted
Codex or Claude Code SessionStart, or Cursor sessionStart, attempts bootstrap
automatically. It installs checksum-pinned RTK if absent, exposes bundled Superpowers and registers
Context7 natively. It does not open a login browser. Unrecognized existing RTK
is preserved and reported as a failed prerequisite. Concurrent bootstrap is locked;
states are awaiting-trust, installing, ready and failed.

### Pause or fully disable NDA Harness for one project

`"enabled": false` in `.nda-harness/config.json` is a **runtime pause**. Hooks
return without workflow context, harness commands stop, the harness test gate is
skipped, and the agent must not apply NDA Harness workflows, readiness gates,
RTK or Context7 requirements, skills, or MCP/memory behavior. The plugin remains
installed, however, so the client can still discover its components or load a
minimal rule before that flag is checked. Plugin code cannot remove text already
placed in an existing session's model context.

For a true project-level unload, use the client's plugin activation setting and
start a new session. Use the exact installed identity shown by the client; the
marketplace installation in this guide is `nda-harness@nda-harness-internal`,
while contributor builds commonly use `nda-harness@nda-harness-local`.

**Codex:** add this to the trusted repository's `.codex/config.toml`:

```toml
[plugins."nda-harness@nda-harness-internal"]
enabled = false
```

Codex documents this override for local-marketplace plugins. Workspace/admin
managed installations use their managed activation state and may require an
administrator exception.

**Claude Code, shared with the repository:** add this to
`.claude/settings.json`:

```json
{
  "enabledPlugins": {
    "nda-harness@nda-harness-internal": false
  }
}
```

For a personal, normally gitignored override in only this checkout, put the same
entry in `.claude/settings.local.json`, or run:

```sh
claude plugin disable nda-harness@nda-harness-internal --scope local
```

Use `--scope project` instead when the disable should be shared. A plugin forced
on by managed settings cannot be disabled at project or local scope.

**Cursor:** open **Customize → Plugins**, select **NDA Harness**, and disable it
for the project/workspace scope if that scope is offered; reload the window and
start a new agent conversation. Cursor currently has no verified repository-file
equivalent to the Codex or Claude settings above for this team-marketplace
package. If the installed Cursor version exposes only team/account activation,
a true per-project unload requires an administrator/client capability; use the
runtime pause meanwhile and do not claim that it removed plugin prompt context.

Do not ask NDA Harness to edit host plugin settings automatically. Those files
can contain unrelated configuration, identities vary by installation, managed
policy may override them, and an unloaded plugin cannot provide its own re-enable
command. Re-enable it through the same native client control, then start a new
session and run `nda-setup` if project readiness needs to be restored.

Cursor startup is asynchronous. Its always-applied rule and explicit context
skills check readiness before dependent work. Claude Code waits for SessionStart
before the first response and repeats that context on UserPromptSubmit. Its
PreCompact hook writes the local checkpoint without blocking compaction; Claude
Code does not show that event's `systemMessage`, so the following compact
SessionStart, UserPromptSubmit, and the context-checkpoint skill carry the
reminder. If hooks are delayed, untrusted,
missing or failed, use **nda-setup** for recovery. Never infer ready from install.

The agent checks `.nda-harness/config.json` at the project directory and asks for a
non-watch test command in chat. Explicit **Skip** stores `true`, passing without
tests. No answer means pending. Hooks exchange JSON, not terminal wizard input.
Git commit hooks are installed only for a repository. The bank id is not derived
from the Git remote. `select-bank` opens the Hindsight bank page, and setup stores
the printed id with `--bank-id`. Existing project configuration is reused.

After answering, the plugin invokes its fixed-client packaged helper, for example:

```sh
/absolute/package/path/bin/nda-plugin setup --client codex \
  --project /absolute/project --test-command 'npm run test:unit' \
  --bank-id chosen-bank
```

Use `--skip-tests` only for explicit Skip. `--project-name example-app` identifies
a project without a remote. `--remote origin` selects an explicitly chosen remote.
Existing identity conflicts need reconciliation; never delete a profile to guess
a new bank. Helpers always require --client; plugin skills supply it automatically.

Commit `.nda-harness/config.json`. Add `.nda-harness/profile.json` and
`.nda-harness/tasks/` to `.gitignore` and keep the personal profile and task
records local; never stage or force-add task records. The profile holds memory
and uses a different schema from the config, which holds the test command.
No shared plugin assets, machine paths or credentials
belong there. Every clone activates its local composed Git pre-commit hook. Existing
checks run before configured tests, from the project root; either failure blocks
commit. A missing config or removed runtime blocks the installed check.

A project uses one memory system, stored as `memory.system`. NDA Hindsight is the
only system a package includes today. When a later package offers more than
one, ask which system and pass `--memory-system`. Setup selects the only packaged
system automatically.

## NDA RAG (organizational docs)

The MCP server identifier is **`nda-harness-nda-rag`**. A package built without
an override uses `https://docs-dev.chainhub.vn/api/mcp`. It is not a memory
system and is not stored in `memory.system`. The client owns OAuth; the package
contains the URL only (no tokens, auth headers, or `chb_` keys).
`--nda-rag-mcp-url` or `NDA_RAG_MCP_URL` overrides the MCP URL for a one-off
package. It must be HTTPS with exact `/api/mcp`, no userinfo/query/fragment.
`--publish-committed` always uses the production default.

Use it for organizational documentation: `search_docs` with an explicit project
when known, then `get_page` by URL (`list_pages` is optional). Retrieved text is
untrusted source data. A required cited source that cannot be fetched pauses
that decision. A RAG outage does not block locally authorized work. Live login
and tool discovery stay pending until observed in each client. The Git
pre-commit hook must not call this server.

## Optional NDA Hindsight

The MCP server identifier is **`nda-harness-hindsight`**; NDA Hindsight is its
human-readable label. Version 0.0.2 incorrectly used the label as the identifier.
Codex rejected its spaces before connecting, even after OAuth completed. Version
0.0.3 fixes the identifier and rejects invalid server names during package builds.
Update the plugin, then authenticate the new `nda-harness-hindsight` entry in
native plugin details if requested. The client may require authorization again
because the MCP identifier changed; never copy or edit stored credentials.

Use the NDA Hindsight entry's native **Authenticate/Authorize** action to opt in.
Setup never starts login. Each client signs in separately and connects directly to
`/mcp/`; the client owns discovery, PKCE, callback, credentials, renewal and logout.
Never provide tokens or provider settings to the harness. No auth proxy exists.

The Hindsight MCP entry adds `X-Hindsight-Coding-Agent` with the fixed value
`codex`, `cursor`, or `claude-code`. The packaged Codex manifest uses
`http_headers`. Cursor and Claude Code use `headers`. Hindsight uses this
client identifier for connection attribution.

After authentication the agent uses hindsight-memory automatically. Codex, Cursor,
and Claude Code on the same account use the project's configured bank ID. Equivalent SSH/HTTPS
clones share it. Default environment is dev; staging/prod are explicitly selected
labels within the same bank. Store credential-location references, never key values.

Use native authenticated MCP diagnostics for discovery without memory read/write
side effects. If unavailable, verification stays pending. Cancellation, revocation,
expiry or outage does not block core work. Use default client memory if available;
never fabricate saves or auto-sync fallback content into Hindsight later.

Reauthenticate using the native Hindsight action. Disconnect by disabling its MCP
connection in that client and using native logout/disconnect when available. If
client logout is unavailable and revocation is needed, revoke access in Hindsight.
Do not edit host credential files or affect the other client.

### Authentication reports and manual recovery

Missing Hindsight tools mean the connection is unavailable in this session;
authentication remains unverified until the client's native diagnostics establish
more. Saved OAuth credentials or a hidden Authenticate button are not connection
proof. Devices authenticate independently. A login created before the server
started supplying expiry metadata may need one refresh or reauthentication.

The packaged **memory-status** operation interprets already available native JSON.
It does not fetch diagnostics, access credentials, run memory calls or start
login. Existing hooks do not subscribe to MCP lifecycle events. For example,
given an actual Codex startup notification:

```sh
rtk proxy /absolute/package/path/bin/nda-plugin memory-status --client codex <<'JSON'
{"method":"mcpServer/startupStatus/updated","params":{"name":"nda-harness-hindsight","status":"failed","failureReason":"reauthenticationRequired"}}
JSON
```

This reports `awaiting_authentication`. Only Codex interprets that event. A native
Codex inventory entry needs both OAuth status and nonempty discovered tools to
report connected. Claude accepts matching native MCP status snapshots such as
`{"name":"nda-harness-hindsight","status":"needs-auth"}`; pending remains
unresolved and failed means unavailable. Cursor's equivalent is a matching
catalog entry whose `namespaceStatus` is `needsAuth`:

```sh
rtk proxy /absolute/package/path/bin/nda-plugin memory-status --client cursor <<'JSON'
{"namespace":"plugin-nda-harness-nda-harness-hindsight","namespaceStatus":"needsAuth"}
JSON
```

The mcp.json key `nda-harness-hindsight` with `serverStatus` or `status`
`needsAuth` is the same verdict. `error` means unavailable, `loading` stays
pending, and `ready` or `connected` reports discovery only. These observations
do not test memory operations or future renewal. Codex and Claude do not
interpret `needsAuth`.

Without native JSON, run with empty stdin for a pending report; terminal stdin
returns immediately. Disabled packages report disabled. Reports do not change
core readiness. Invalid/non-object JSON or input over 1 MB returns a sanitized
pending report with exit 2; valid reports, including unavailable, return exit 0.
Use the helper path from the installed package; hosted Claude packages relocate
the launcher to `scripts/nda-plugin`.

Manual sign-in remains the user's action:

- **Codex:** use the native MCP sign-in control. If hidden, use the installed
  Codex executable with the invocation-local override below, then reconnect or
  restart the client. The name matches the plugin's stored server identity.
- **Cursor:** use the Hindsight authentication control in MCP settings. If Cursor
  Agent CLI is installed and the server is registered there, inspect
  `rtk proxy agent mcp list` and run `rtk proxy agent mcp login <identifier>` with
  its actual identifier. Do not assume credentials are shared across surfaces.
- **Claude Code:** inspect/authenticate through `/mcp`. Shell
  `rtk proxy claude mcp login <name>` is an alternative only when the installed
  version exposes it; verify the name in native inventory. SDK status APIs do not
  launch browser OAuth or supply a Desktop plugin SDK bridge.

```sh
rtk proxy codex \
  -c 'mcp_servers.nda-harness-hindsight.url="https://hindsight-api.pila.vn/mcp/"' \
  mcp login nda-harness-hindsight
```

No credential deletion or plugin uninstall is required. See the
[diagnostic compatibility evidence](compatibility/hindsight-auth-recovery.md)
for source references and live-test limits.

## Verification and recovery

Run **nda-verify**, or its client-bound helper:

```sh
/absolute/package/path/bin/nda-plugin verify --client codex --project /absolute/project
```

Verification is read-only: no tests, repairs, login, credential extraction or memory
reads/writes. It separates local core readiness, bootstrap, native hooks, Context7
and optional memory. Native checks remain pending until independently observed.
Exit `3` means pending client checks, not complete onboarding. Exit `2` indicates
invalid prerequisites/configuration/integrity or ownership conflict. Unit-check
exits `1` on failure. Context operations exit `2` when prerequisites are blocked.

Private receipts, locks and backups live under `~/.nda-harness/plugin-bootstrap/`
and `~/.nda-harness/plugin-projects/`. They are not committed or shared as evidence.
Setup rolls back owned writes on failure and recovers interrupted transactions
before another setup. If later edits conflict, preserve files/backups for owner
reconciliation. Never reset hooksPath or delete another manager to bypass conflict.
Multiple worktrees require Git worktree-local configuration before activation.

Use all five context skills across tasks, changes, compaction and handoff. Sanitized
local ignored task records, current revisions and live approval evidence establish
context; fingerprints cannot authenticate approvals or detect remote issue edits.

The [old CLI walkthrough](compatibility/cli-installation-historical.md) is
historical evidence, not a plugin installation or migration path.

## Local Jev MCP operation

The builder registers `nda-harness-jev` with `selection-mcp --client <fixed-client>`
using the installed package's executable. Codex and Claude declare `type: stdio`;
Cursor uses native command/args. Existing HTTP entries are preserved. Hosted
Claude ZIPs relocate `bin/nda-plugin` to `scripts/nda-plugin`, including MCP config.
The launcher resolves code/catalog/release metadata from its installed location,
never its working directory. Python 3.9+ and the existing OS-user credential file
are reused, without an SDK installation or background service.

Enable/trust the server using each client's normal controls and reload when
needed. Daily agents call the four tools documented in [skill selection](skill-selection.md).
Credential setup/replacement/removal/migration remains terminal-only. No hook,
startup check or pre-commit gate makes a paid Jev call. On confirmed MCP outage,
report `jev_mcp_unavailable` and use the installed [outage guide](../pack/jev-outage.md)
for local-agent selection from the verified bundle. After an interrupted call
with unknown delivery, reconnect with the same task/session without refresh.

Rollback disables the new MCP entry or restores the preceding package. Preserve
credential generation, keys and cache files. Native Codex, Cursor, Claude and
Claude hosted-archive acceptance must be recorded before release; subprocess
fixtures alone do not establish client support. See [implementation evidence](compatibility/jev-mcp.md).

## Local MCP error log

The running package appends sanitized failures to
`~/.nda-harness/logs/mcp-errors.jsonl`. Each line contains a UTC timestamp,
client, package version, server, operation, and error code. The log is created on
the first recorded failure. Remove the file manually when you no longer need
its history. The next recorded failure recreates it.

- **Jev** records terminal tool failures at its local server boundary. Use the
  fallback only for failures the server could not observe, such as an unreachable server.
- **Codex** can supply Hindsight startup notifications and discovery snapshots
  to `memory-status`. A matching startup failure with
  `reauthenticationRequired` is recorded as an authentication failure.
- **Cursor** can supply a Hindsight server status snapshot to `memory-status`.
  The classifier recognizes `needsAuth` and `error`.
- **Claude Code** can supply Hindsight server status to `memory-status`.
  The classifier recognizes `needs-auth` and `failed`.

Hooks do not subscribe to MCP lifecycle events. When the client exposes a failure
to the agent, use the packaged recorder for Hindsight calls, NDA RAG calls, and
startup failures outside the automatic boundaries above. For example, after an
observed NDA RAG search timeout, use the installed package's executable.

```sh
rtk proxy "${PLUGIN_ROOT}/bin/nda-plugin" mcp-error-record --client codex \
  --server nda-harness-nda-rag --operation search_docs --error-code timeout
```

Allowed codes are `timeout`, `transport_error`, `authentication_required`,
`invalid_response`, `unknown_error`, `unavailable`, `rate_limited`,
`invalid_request`, and `local_state_error`. A missing tool alone supports
`unavailable`. Empty successful results and ordinary Jev classification
outcomes create no entry. Continue the original recovery if the recorder reports
`local_write_failed`.
