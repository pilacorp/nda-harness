# NDA Harness

Strict and autonomous spec-driven development for DeepSeek Harness. The plugin
registers workflow tools for isolated specialist roles (spec author, fresh
reviewer, implementer, fresh implementation reviewer) and a read-only view of
local task state and, when strict mode uses GitHub, assigned issue and pull
request evidence. Autonomous mode needs no GitHub issue, sign-off, spec PR or
credentials.

## Where it appears

- **Issues** sits in the conversation header beside *Chat* and *Trajectory*. It
  is the management surface: assigned GitHub issues when available, plus local
  tasks read from `.nda-harness/tasks/`, each with its mode, spec, stage and status.
- **The right sidebar** holds one issue's detail: the spec rendered inline, its
  pull requests with reviewers and checks, and the recorded stage. It opens by
  pressing an issue in the Issues tab or in the Session panel.
- **The Session panel** keeps a short glance of the same issues while you work
  in Chat, so switching tabs is not required to see status.
- **NDA Hindsight** on this page signs in to the memory service. It appears
  because the plugin also brings in the MCP servers described below.

## MCP servers

The plugin connects the same two MCP servers the NDA Harness packages for Claude
Code, Codex and Cursor ship, so a DeepSeek Harness session has the same tools:

| Server | Purpose | Sign-in |
| --- | --- | --- |
| `nda-harness-hindsight` | Project memory: recall and retain notes for the bank in `.nda-harness/profile.json` | Required |
| `nda-harness-context7` | Up-to-date library and framework documentation | None |

The server names match the other clients, so one project bank and one set of
permission rules read the same everywhere. Hindsight's tools appear as
`mcp__nda-harness-hindsight__<tool>`.

### Signing in to NDA Hindsight

Use **Connect** in the NDA Hindsight section on this page. Authorization
completes in a browser on the computer running DeepSeek Harness. Until it does,
Hindsight lists no tools and shows as not connected — that is the expected state
before the first sign-in, not a failure.

DeepSeek Harness owns the whole flow: discovery, PKCE, the callback, credential
storage, refresh and sign-out. The plugin bundles no token, no `Authorization`
header, no identity-provider setting and no auth proxy, and never asks you for a
token. Each client signs in separately; **Sign out** removes the sign-in stored
on this computer and does not revoke the token on the server.

Hindsight requests carry `X-Hindsight-Coding-Agent: dsh`, which identifies the
client family for connection attribution on the team usage page. It carries no
user or project data.

## The halves

This plugin has a Host half and a Client half, because the browser cannot reach
GitHub, plus an MCP half that needs neither.

- The **Host half** runs in the DeepSeek Harness application process. It finds
  the repositories in your workspace, asks GitHub through the `gh` CLI already
  signed in on this machine, and writes the answer to a cache file.
- The **Client half** runs in the page. It reads that cache, reads the specs and
  task records from the checkout, and draws the panel and the detail tab.
- The **MCP half** registers the two servers above for as long as the plugin is
  installed and enabled. Disabling or uninstalling the plugin withdraws them and
  their tools; your saved Hindsight sign-in is reused if you install it again.
- The **Workflow host** exposes `nda_workflow` and `nda_handoff` backed by the
  bundled shared runtime. It enforces strict/autonomous state, role separation,
  fresh reviewer identities, review/verification evidence and committed-baseline
  governance. It never grants human approval or edits reviewed code.

## Requirements

Python 3 is required for the bundled workflow runtime. The GitHub CLI (`gh`) is
required only for strict GitHub evidence and live issue views; autonomous
projects need neither `gh` nor a remote. Local tasks remain visible without it.

The MCP servers are independent of `gh`: they connect without it, and a GitHub
problem never stops them.

## What it reads

| Source | Used for |
| --- | --- |
| `gh api graphql` | Assigned issues, their pull requests, reviewers, checks |
| `.git/config`, `.git/HEAD` | Which repositories the workspace holds, and their branches |
| `docs/sdd/*.md`, `specs/*.md`, `docs/superpowers/specs/*.md` | The developer spec of an issue |
| `.nda-harness/tasks/*.md` | Stage, task type, and next action |
| `.nda-harness/tasks/*/state.json` | Local strict/autonomous task stage, mode, blocker and review/verification state |

Spec directories resolve under the Session's working directory **and under each
folder directly below it that holds a `specs`, `docs`, or `.nda-harness`
directory**, so a workspace that is a parent folder of several repositories
works without opening each one in its own Session.

Only the first 40 lines of a spec header, 60 lines of a task record, and 600
lines of a spec body are read. At most 8 repositories are queried, 30 pull
requests each.

## Which issues

Issues **assigned to you**, in those repositories: open ones first, then ones
closed within the last 14 days under *Recently done*, so a finished sprint is
still readable. An issue nobody is assigned to does not appear, even when it has
a spec.

## How an issue maps to a spec

Two independent links, both used:

1. **The spec header** your developer-spec template already requires —
   `Feature issue: [owner/repo#57](…/issues/57)`. The key may be
   `Feature issue` or `Primary issue`, as a key/value line or a table row. Text
   after the word `related` is ignored because it names other issues.
2. **The pull request** that references the issue. GitHub's own closing link is
   read first; because NDA spec PRs use `Refs #57` on purpose — so that merging
   a spec does not close its issue — the body is also scanned for
   `closes`, `fixes`, `resolves`, `refs`, and `part of`.

A pull request counts as the **spec PR** when every file it changes lies in a
spec directory; otherwise it is the implementation PR. Both are shown.

Nothing is inferred from a branch name: NDA policy keeps task identity, stage,
and approval out of branch names, and so does this plugin.

## How often GitHub is asked

Polling follows the cadence DeepSeek Harness itself uses, by state rather than a
flat timer:

| Condition | Interval |
| --- | --- |
| An open pull request with pending checks | 2 minutes |
| Anything else | 5 minutes |
| After a failure | doubling, up to 10 minutes |
| No browser page connected | nothing is asked at all |

A branch change in any discovered repository also triggers one read.

Both surfaces state when GitHub was last read — *GitHub as of 17:43* — and add
how long ago once that passes six minutes. The page follows the cache file, so a
Host read reaches an open page about a second after it lands, without waiting for
the panel to be reopened.

**Refresh** in the Issues tab re-reads GitHub now. An installed bundle cannot
declare a Remote, so the button runs the `nda-harness-refresh` session command,
which waits for the real read and reports its result; the control is disabled
while it runs, and a failure says why. Because it goes through the command bus,
each press also leaves a command entry in the session log, and the command is
visible in the slash-command menu.

## When the drift warning appears

The detail tab warns that an issue was edited after its spec recorded a
fingerprint. It compares the spec's `Issue updated at` with GitHub's
`lastEditedAt`, which changes only when the title or body is edited — assigning
the issue, labelling it, commenting on it or closing it all move GitHub's
`updatedAt` without touching the text a fingerprint covers, so none of them
raise the warning.

## Privacy

- No token is read, stored, or logged; `gh` owns authentication.
- The cache keeps issue and pull request **titles and states**, never issue or
  pull request body text; only the issue numbers are taken from a body.
- The cache lives in `~/.nda-harness/dsh-sdd/`, one file per workspace, named by
  a digest so no path appears in a filename, written `0600` in a `0700`
  directory.
- Every GitHub call is a read. Nothing is written to the repository or to
  GitHub, and the plugin grants no approval: the stage it shows is copied from
  the task record, and the `nda-plugin` helper plus human review remain the only
  authorities.
- The Hindsight sign-in is stored by DeepSeek Harness, never by this plugin, and
  is never written to the cache or the session log.

## Limits

- **Refresh is Host-driven.** An installed bundle cannot declare a Remote, so
  the page cannot ask the application process to re-query. The panel re-reads
  the cache and shows its age; GitHub is re-read on the schedule above.
- **No Host `Config`.** A plain-JavaScript bundle cannot import the schema
  runtime, so intervals, caps, and spec directories are constants in source.
- `reviewDecision` is unavailable in `gh search`, so reviewers come from a
  per-repository query — hence the 8-repository cap.
- The spec renders through a small built-in Markdown renderer covering
  headings, paragraphs, lists, fenced code, tables, blockquotes and links. Raw
  HTML is dropped. **Open in file preview** hands the file to the shipped
  Markdown preview when exact fidelity matters.
- Reviewer avatars are not fetched; reviewers appear as logins with verdicts.
- The section renders nothing when the workspace holds no issue, spec, or task
  record, so an unrelated workspace gains no empty section.
- **A refused MCP server is skipped.** If another plugin or profile entry
  already uses one of the two server names, that server is logged and left out;
  the other server and the Issues panel keep working.

## Session commands

The Issues panel and slash menu keep these command names:

- `nda-harness-refresh` re-reads GitHub.
- `nda-harness-full-sdd` promotes a task to Full SDD when the revision matches and a reason is given.
- `nda-harness-accept-conflict` and `nda-harness-reject-conflict` accept or reject a patch conflict.
- `nda-harness-capture-reject` and `nda-harness-capture-mode` control OpenViking capture preview.

Refresh stays on the Issues Host. Full SDD and conflict commands are registered by the workflow host. Capture commands are registered by the OpenViking host.

## Cordis rows

The bundle inserts the Issues Host, MCP, OpenViking, workflow, tool-policy, preset helper, delegation, context, worktree manager, and the `@deepseek-ai/dsh-agent-preset` row with id `nda-harness`. That agent-preset row remounts compaction, command-compact, and tool-result-pruner. Scheduler reservation and Decision rule fallback stay imported libraries; they are not empty Cordis rows. Preset `nda-harness` is registered once.
