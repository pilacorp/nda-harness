# NDA Harness plugin for DeepSeek Harness

`plugin/dsh/` is a DeepSeek Harness bundle that runs the shared **strict or autonomous SDD workflow** inside a Harness Session. Strict retains authorized GitHub issues, human-approved merged specs and reviewed implementation PRs; autonomous uses the user request directly and local task/spec artifacts with no GitHub issue, sign-off or PR requirement. Both use the same isolated roles: spec author, fresh spec reviewer, implementer and fresh implementation reviewer. An **Issues** tab lists assigned GitHub issues when available and local tasks from `.nda-harness/tasks/`; pressing one opens the spec, governance evidence, stage and blockers in the right sidebar.

The same tab is reachable from the right sidebar itself: expand it and pick **NDA Harness** among the guide cards, beside Files, Terminal and Browser. Opened that way it lists the issues first, so the sidebar is a way in rather than only a destination.

The panel is a read-only view over artifacts the workflow already produces and grants no approval. The separate workflow host exposes `nda_workflow` and `nda_handoff` tools that run the shared state machine; human approval and independent reviewer verdicts are never inferred by the panel or hooks.

The bundle also brings in the two MCP servers the Claude Code, Codex and Cursor packages ship, so a DSH session has the same memory and documentation tools as the other three clients. See [MCP servers](#mcp-servers).

## Install

```sh
dsh plugin install /path/to/nda-harness/plugin/dsh
```

Or use **Plugins → Add plugin** with that directory. Requires DeepSeek Harness `^0.3.0-rc.1`, the Web client and Python 3 for the bundled workflow runtime. The GitHub CLI (`gh`) is required only for strict GitHub reads; the bundle declares no npm dependency.

## The two halves

The browser cannot reach GitHub: no page may spawn a process, and an installed bundle cannot declare a Remote. So the work is split, which is why the plugin has both an `index.js` and a `client.js`.

| Half | Runs in | Does |
| --- | --- | --- |
| Host (`index.js`) | The Harness application process | Finds repositories, runs `gh api graphql`, writes a cache file |
| Client (`client.js`) | The page | Reads that cache plus the checkout, draws the panel and the detail tab |
| Workflow host (`workflow.js` + `runtime/`) | The Harness application process | Registers `nda_workflow` / `nda_handoff`, runs the bundled strict/autonomous task state machine and builds isolated role handoffs |

The cache is the bridge: `~/.nda-harness/dsh-sdd/<digest>.json`, one file per workspace, mode `0600`. The Client computes the same digest from the workspace root, so no path is hardcoded.

`mcp.js` is independent: it registers MCP servers and needs neither GitHub nor the page. `workflow.js` is independent of `gh`; autonomous governance is resolved from a committed local target baseline.

### Which roots are followed

The Host half follows the Harness Workspace registry and the directory of the Session that presses Refresh. It re-reads both at activation, whenever the registry becomes available, on every polling cycle, and on every manual refresh, so a Workspace opened after the plugin loaded is still found. A path that no longer exists, or that is a file, contributes nothing instead of failing the read; repeated spellings of the same directory are collapsed through `realpath`.

That matters because the registry is a separate plugin: it activates after its own persistence bootstrap, which can be later than this bundle. Reading it once at activation used to leave the Host following nothing for the whole process, so Refresh answered *no workspace is being followed yet* no matter how many workspaces were open. Because the digest in the cache filename comes from the root string, both halves use the same canonical path — a symlinked spelling would otherwise write and read different files.

## MCP servers

The other three clients declare their servers in a native `mcp.json` / `.mcp.json` that the client reads directly. DSH has no such file — servers come from the MCP manager — so `plugin/dsh/mcp.js` registers them instead. A registration lasts exactly as long as the bundle is installed and enabled; disabling or uninstalling withdraws the servers and their tools.

| Server key | Endpoint | Auth |
| --- | --- | --- |
| `nda-harness-hindsight` | `https://hindsight-api.pila.vn/mcp/` | Client-owned OAuth |
| `nda-harness-context7` | `https://mcp.context7.com/mcp` | None |

The keys match the other packages, so one project bank and one set of permission rules read the same across clients. The key is also the tool namespace: Hindsight's tools arrive as `mcp__nda-harness-hindsight__<tool>`. That name is a pinned contract — renaming the server invalidates session history and permission rules.

Each server is its own `cordis.patch.yml` row concern inside one plugin row: a server the manager refuses — a name an existing entry already holds — is logged and skipped, and the other server plus the Issues panel keep working.

### Attribution header

Hindsight receives `X-Hindsight-Coding-Agent: dsh`, the client-family identifier beside the existing `codex`, `cursor` and `claude-code`. It carries no user or project data, and the server contract treats the header as optional. Context7 receives no such header.

### Authentication

Hindsight declares only `oauth.credentialKey`, the stable address `mcp-client/nda-harness-hindsight`; a reinstalled bundle therefore reuses its saved grant. DSH owns discovery, PKCE, the callback, credential storage, refresh and sign-out, exactly as `plugin/skills/hindsight-memory/SKILL.md` and `specs/hindsight-auth-recovery.md` require of every client. No token, `Authorization` header, identity-provider setting or auth proxy is bundled.

Sign-in is the **NDA Hindsight** section on this bundle's **Plugins** page, which `mcp.js` registers with `mcpAccounts`: **Connect**, **Authorize again** and **Sign out**. The manager authorizes only Host callers, so without that registration no browser surface could obtain the grant. Authorization completes in a browser on the computer running DSH.

Until that grant exists the server sits in `waiting-authorization` and lists no tools — a disconnected Hindsight is the expected state before first sign-in, not a defect. Each client signs in separately; signing out here does not revoke the token remotely.

## What it reads

| Surface | Read |
| --- | --- |
| `gh api graphql` | Assigned issues, pull requests, reviewers, check rollups |
| `.git/config`, `.git/HEAD` | Repositories in the workspace and their branches |
| Spec directories | `docs/sdd/`, `specs/`, `docs/superpowers/specs/`, one level deep |
| `.nda-harness/tasks/*.md` | Stage, task type, next action |
| `.nda-harness/tasks/*/state.json` | Local task mode, stage, blockers, review and verification evidence |

Spec and task paths resolve under the Session's working directory **and under each folder directly below it holding `specs`, `docs`, or `.nda-harness`**, so a parent folder of several repositories works without a Session per repository.

## Which issues, and how they map to specs

Issues **assigned to you** in those repositories — open first, then closed within 14 days under *Recently done*. An unassigned issue does not appear even when it has a spec.

The issue↔spec link is read two ways, both used:

- **The spec header** the developer-spec template requires: `Feature issue: [owner/repo#57](…)`, as a key/value line or a table row. Text after `related` is ignored.
- **The pull request reference.** GitHub's own closing link is read first; because NDA spec PRs use `Refs #57` deliberately — so merging a spec does not close its issue — the body is also scanned for `closes`, `fixes`, `resolves`, `refs`, `part of`. On this repository, GitHub's link alone resolves 3 of 30 PRs; adding the body scan resolves 8 more.

A PR whose changed files all lie in a spec directory is the **spec PR**; otherwise it is the implementation PR. Branch names are never used to infer identity or stage.

## Polling

By state, matching DeepSeek Harness's own cadence, not a flat timer:

| Condition | Interval |
| --- | --- |
| Open PR with pending checks | 2 min |
| Otherwise | 5 min |
| After failures | doubling to 10 min |
| No page connected | nothing |

A branch change also triggers one read, and each cycle re-reads the workspace list so a workspace created since the last one is picked up without pressing Refresh.

Both surfaces print when GitHub was last read (*GitHub as of 17:43*, with the age added past six minutes), and the page watches the cache file so a Host read appears within about a second. **Refresh** in the Issues tab forces a read now: the page cannot call the application process directly, so the button runs the `nda-harness-refresh` session command and waits for its result. That costs one visible slash command and a command entry in the session log per press.

## What it never does

- Writes no commit and no GitHub mutation. Refresh may mark a local task completed when its linked GitHub issue is already closed.
- Stores no token; `gh` owns authentication. The cache holds titles and states, never issue or PR body text.
- Grants no approval. The stage shown is copied from the task record; the `nda-plugin` helper and human review remain the only authorities.

## Limits

- **Refresh goes through the command bus.** An installed bundle cannot declare a Remote, so the Refresh button runs a session command. It works, and waits for the real read, but the command appears in the slash-command menu and each press is logged to the session.
- **No Host `Config`**, for the same reason: intervals, caps, and spec directories are constants in source.
- `reviewDecision` is absent from `gh search`, so reviewers require a per-repository query — hence the 8-repository and 30-PR caps.
- The spec renders through a small built-in Markdown renderer (headings, lists, fenced code, tables, blockquotes, links; raw HTML dropped). **Open in file preview** hands the file to the shipped renderer when fidelity matters.

## Where the pieces live

| Path | Purpose |
| --- | --- |
| `plugin/dsh/index.js` | Host half: discovery, `gh` queries, issue↔PR join, cache, polling |
| `plugin/dsh/mcp.js` | MCP half: the two server registrations and the Hindsight account |
| `plugin/dsh/workflow.js` | Host workflow tools and isolated role handoff builder |
| `plugin/dsh/runtime/nda_harness/` | Bundled shared strict/autonomous state machine |
| `plugin/dsh/client.js` | Panel rows, detail tab, Markdown renderer, spec and task parsers |
| `plugin/dsh/package.json` | Manifest: patch, both halves, locale exports, icon |
| `plugin/dsh/cordis.patch.yml` | Host, MCP, OpenViking, workflow, tool-policy, preset, delegation, context, worktree, and the `nda-harness` agent-preset compaction remount |
| `plugin/dsh/docs/DETAIL.md` | Plugin detail page shown in **Plugins** |
| `plugin/dsh/locale/` | Titles and descriptions, English and Vietnamese |

## Session commands

`index.js` registers `nda-harness-refresh`. `workflow.js` registers `nda-harness-full-sdd`, `nda-harness-accept-conflict`, and `nda-harness-reject-conflict`. `openviking.js` registers `nda-harness-capture-reject` and `nda-harness-capture-mode`.

Production L1, Decision, Direct MCP, Skill Hub, capture, parallel write, and arbitrary shell stay disabled. Decision rule fallback still assigns the stage role when Decision is off.
