# NDA OpenCode pack

Opt-in pack for T3 Code and OpenCode 2. This pack stages the official `@openviking/opencode-plugin@2026.12.25` and its bundled MCP, plus the local `nda-decision` classifier plugin.

## Ownership

- T3 owns top-level threads and separate worktrees.
- OpenCode owns agents inside a task.
- OmniRoute handles every coding model request.
- OpenViking provides shared repository search and personal memory with a per-developer user key.
- CI remains authoritative for mandatory checks.

## Compatibility notes

Offline CLI tests used OpenCode `v2.5.1`. T3 Code `0.1.18` was detected. The pack has one
completed live T3 run per workflow on a single behavior change, plus a live Jev
classification result; those runs are recorded in `VERIFICATION.md` (2026-12-28). General T3 support,
gateway-failure behaviour, live skill loading and cross-session memory recall are not
established by them. The separate Railway staging smoke checks are in
[Observed results and limits](../docs/railway-staging.md#observed-results-and-limits).

OpenCode 2 native shapes used here:

- `providers` with `@opencode/ai/providers/openai-compatible`
- `policies` `provider.use` deny-all then allow `omniroute`
- `permissions` ordered rules, `shell` / `edit` / `subagent`
- `plugins` with pinned `@openviking/opencode-plugin@2026.12.25` and local `nda-decision`
- `skills` as an array, plus copied skill directories
- file agents in `.opencode/agents` and `~/.config/opencode/agents`
- file commands in `.opencode/commands`

Do not install the Superpowers OpenCode plugin from this pack. Superpowers skills are staged as files. OpenViking uses the official plugin, not pack-provided Direct MCP. OpenCode 2.5.1 accepts the V2 `plugins` array. Upstream installer docs still show the V1 `plugin` key; OpenCode 2 normalizes that key to `plugins`. The published OpenViking OpenCode MCP snippet still shows V1 `mcp.openviking` / `enabled`; this pack does not write that Direct MCP entry. The plugin registers a local stdio MCP proxy (`servers/mcp-proxy.mjs`) with `codemode: false`.

On OpenCode 2.5.1, a config `plugins` entry is not enough for an immediate download during a short `plugin list`. Run `opencode plugin add @openviking/opencode-plugin@2026.12.25` in the same environment that will start OpenCode, then confirm server logs show `loading plugin`. `opencode mcp list --standalone` and `opencode plugin list --standalone` can still report no servers or plugins even after a successful load. Confirm bundled MCP registration from the plugin log `~/.config/opencode/openviking/openviking-memory.log`. Always pass `--standalone` in isolated homes so the CLI does not attach to the desktop background service. Isolated setup does not run `plugin add`, because that command can rewrite `opencode.json` and break rollback checksums.

Known OpenCode issue: a new session can briefly fall back to a built-in free model before policies settle ([#66110](https://github.com/anomalyco/opencode/issues/66110)). Pass `--model omniroute/main` from the launcher when possible.

## Setup, diagnose, remove

Default is preview. Apply only to an isolated home. Applying the pack is the opt-in consent step for automatic OpenViking capture.

```sh
# Preview
opencode/scripts/setup.sh --home /tmp/nda-oc-home --project /tmp/nda-oc-project

# Stage
opencode/scripts/setup.sh --apply --home /tmp/nda-oc-home --project /tmp/nda-oc-project

# Download the official plugin into the isolated home without touching the active profile
HOME=/tmp/nda-oc-home XDG_CONFIG_HOME=/tmp/nda-oc-home/.config \
  XDG_DATA_HOME=/tmp/nda-oc-home/.local/share XDG_CACHE_HOME=/tmp/nda-oc-home/.cache \
  opencode plugin add @openviking/opencode-plugin@2026.12.25

# Diagnose without printing secrets
HOME=/tmp/nda-oc-home opencode/scripts/diagnose.sh --home /tmp/nda-oc-home --project /tmp/nda-oc-project

# Remove pack files, keep unrelated settings
opencode/scripts/remove.sh --apply --home /tmp/nda-oc-home --project /tmp/nda-oc-project
```

The scripts refuse the real user home so the active profile stays untouched. Repeating setup checks the staged files. To upgrade from the earlier Direct MCP pack or from a pack without `nda-decision`, remove with the same home and project first. If a staged file was edited, removal stops. Keep the isolated home private because the manifest stores the original configurations. Unrelated agents, plugins, MCP servers, OmniRoute aliases, and settings are preserved. Setup migrates a leftover V1 `plugin` key to `plugins` and removes a Direct MCP `openviking` entry so the official plugin is the only OpenViking MCP registration. Disable decision routing without removing the pack by setting `NDA_DECISION_ENABLED=0` and restarting OpenCode.

Export names from `templates/env.example`. Keep values out of Git. The Railway staging examples are `https://omniroute-staging-7fc631a7.up.railway.app/v1` for `OMNIROUTE_BASE_URL` and `https://openviking-staging.up.railway.app` for `OPENVIKING_URL`. Put the per-user OpenViking key in the process environment or in `~/.openviking/ovcli.conf` (mode `0600`). Never use a ROOT/admin key. Setup does not write credentials.

[Railway staging](../docs/railway-staging.md) covers the pack provider and the separate OmniRoute v2 plugin profile, precedence, restart, rollback and smoke checks. Use only one of those two OmniRoute configurations in a profile.

## T3

1. Install OpenCode 2.0.18+; this pack was checked on 2.5.1.
2. Enable OpenCode in T3 Settings → Providers.
3. Leave Server URL empty for the managed local server, or point it at an external OpenCode server.
4. Put `OMNIROUTE_*` and optional `OPENVIKING_*` in the environment T3 uses to start OpenCode. For a local background service: `opencode service set env NAME value`.
5. After config or credential changes, choose Refresh provider status.
6. Project models load when that project's picker opens.

T3 inherits the OpenCode process environment. It discovers models from the OpenCode catalog. With this pack, that catalog should list only `omniroute/*` aliases.

## Models

| Alias | Environment | Use |
| --- | --- | --- |
| `omniroute/main` | `OMNIROUTE_MODEL_MAIN` | Primary coding |
| `omniroute/small` | `OMNIROUTE_MODEL_SMALL` | Title, compaction, summary |
| `omniroute/specialist` | `OMNIROUTE_MODEL_SPECIALIST` | Spec, explore, review |

Each environment value is the model ID sent to the gateway. Choose IDs that the gateway lists; see [OpenCode pack provider](../docs/railway-staging.md#opencode-pack-provider).

If OmniRoute is down, requests fail. The pack does not configure OpenAI, Anthropic, or OpenCode free models as fallback.

## Memory

OpenViking is optional. Missing or invalid credentials leave coding usable. After opt-in apply, the official plugin:

- recalls memories, resources, and skills on each prompt
- captures each turn at execution end, including tool calls and tool output
- commits before compaction and at session deletion
- extracts personal memory on the server after commit, according to the server Personal memory policy
- searches shared repositories under `viking://resources/`

Data uploaded after activation can include user prompts, assistant turns, tool output, and child sessions. Subagent sessions are stored as `oc-<parent>__subagent-<child>` unless `OPENVIKING_SKIP_SUBAGENT_SESSIONS=1`. Injected recall blocks are stripped before capture. Secrets pasted into a session can still be uploaded.

Disable capture without removing the pack by setting `OPENVIKING_AUTO_CAPTURE=0` or `OPENVIKING_MEMORY_ENABLED=0`, then restart OpenCode. Full rollback is `remove.sh --apply` on the same isolated home and project. Rollback restores the original configuration and does not delete server-side memories already committed.

If OpenViking is offline, coding continues. Failed writes go to `~/.openviking/pending` and replay later, for up to 7 days.

Main/orchestrator may search when needed. Reviewers, explorers, and developers deny OpenViking tools. OpenCode cannot give each subagent a separate MCP identity. Reviewer permissions are the isolation control for tools, and they do not stop plugin lifecycle capture of child sessions.

Workspace scope: user key, `viking://resources/` for shared docs, `viking://~/` for personal memory, no admin key.

Personal memory test across sessions, live only: in session A, state a synthetic preference; end or compact the session so the plugin commits; wait for server extraction; in session B, ask for that preference and confirm recall. Use authorized test accounts and synthetic content only.

## Workflow

Default agent: `nda-orchestrator`. Commands: `/develop`, `/review`, `/verify`. If slash commands are unavailable, paste the plain prompt from the command file.

The `nda-decision` plugin classifies a new coding task on prompt admission and injects L1/L2/L3 instructions before the orchestrator model call. Missing classifier credentials fall back to L2, then the local risk floor. Disable with `NDA_DECISION_ENABLED=0`. Request-level model routing is a separate opt-in: set `NDA_MODEL_ROUTING=1` in the OpenCode server environment, keep `nda-orchestrator` and `omniroute/implement` selected, and restart OpenCode. L1, L2, and L3 then use `omniroute/ask`, `omniroute/implement`, and `omniroute/plan` for that primary request only. Any other selected model is left unchanged. `NDA_MODEL_ROUTING=0` turns routing off and leaves classification running. These OmniRoute aliases are the live combo IDs used by T3 and Orca profiles. The pack provider still publishes `main` / `small` / `specialist`, and direct Go profiles keep their subscription model IDs. The same plugin also guards OpenCode numbered reads and writes: a proven complete read is shown to the model as raw source, and a write that repeats the decorated `Read file` display is rejected with retry guidance. That guard stays on when classification is disabled. Details: `docs/decision-plugin.md` and `docs/numbered-write-guard.md`.

Roles: spec author, explorer, developer, independent reviewer. Reviewer inputs are intent, spec, diff, and test results. L1 does not require those children.

Autonomous is the default. Strict mode keeps explicit approvals and is independent of level. Superpowers TDD, debugging, and verification still apply. Superpowers approval prompts are skipped in autonomous mode.

See `docs/scenario-matrix.md`, `docs/live-checklist.md`, `docs/decision-plugin.md`, and `VERIFICATION.md`.

## Tests

```sh
python3 -m unittest opencode.tests.test_pack -v
python3 -m unittest example.test_normalize -v
node --test opencode/tests/decision.test.mjs
node --test opencode/tests/numbered-write.test.mjs
node --test opencode/tests/model-routing.test.mjs
```

Run the example command from `opencode/`.
