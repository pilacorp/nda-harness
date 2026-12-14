# NDA Harness plugin for DeepSeek Harness

`plugin/dsh/` is a DeepSeek Harness bundle that puts the SDD flow — **GitHub issue → developer spec → implementation** — inside a Harness Session. An **Issues** tab in the conversation header lists the issues assigned to you; pressing one opens a right-sidebar tab with the spec rendered inline, the spec's pull request, its reviewers and checks, and the stage from the local task record.

The same tab is reachable from the right sidebar itself: expand it and pick **NDA Harness** among the guide cards, beside Files, Terminal and Browser. Opened that way it lists the issues first, so the sidebar is a way in rather than only a destination.

It is a view over artifacts the workflow already produces. It changes no part of the process, and it grants no approval.

## Install

```sh
dsh plugin install /path/to/nda-harness/plugin/dsh
```

Or use **Plugins → Add plugin** with that directory. Requires DeepSeek Harness `^0.3.0-rc.1`, the Web client, and the GitHub CLI (`gh`) signed in. The bundle declares no npm dependency.

## The two halves

The browser cannot reach GitHub: no page may spawn a process, and an installed bundle cannot declare a Remote. So the work is split, which is why the plugin has both an `index.js` and a `client.js`.

| Half | Runs in | Does |
| --- | --- | --- |
| Host (`index.js`) | The Harness application process | Finds repositories, runs `gh api graphql`, writes a cache file |
| Client (`client.js`) | The page | Reads that cache plus the checkout, draws the panel and the detail tab |

The cache is the bridge: `~/.nda-harness/dsh-sdd/<digest>.json`, one file per workspace, mode `0600`. The Client computes the same digest from the workspace root, so no path is hardcoded.

## What it reads

| Surface | Read |
| --- | --- |
| `gh api graphql` | Assigned issues, pull requests, reviewers, check rollups |
| `.git/config`, `.git/HEAD` | Repositories in the workspace and their branches |
| Spec directories | `docs/sdd/`, `specs/`, `docs/superpowers/specs/`, one level deep |
| `.nda-harness/tasks/*.md` | Stage, task type, next action |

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

A branch change also triggers one read.

Both surfaces print when GitHub was last read (*GitHub as of 17:43*, with the age added past six minutes), and the page watches the cache file so a Host read appears within about a second. **Refresh** in the Issues tab forces a read now: the page cannot call the application process directly, so the button runs the `nda-harness-refresh` session command and waits for its result. That costs one visible slash command and a command entry in the session log per press.

## What it never does

- Writes nothing: no repository file, no commit, no GitHub mutation. Every call is a read.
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
| `plugin/dsh/client.js` | Panel rows, detail tab, Markdown renderer, spec and task parsers |
| `plugin/dsh/package.json` | Manifest: patch, both halves, locale exports, icon |
| `plugin/dsh/cordis.patch.yml` | The single `nda-harness` row the bundle inserts |
| `plugin/dsh/docs/DETAIL.md` | Plugin detail page shown in **Plugins** |
| `plugin/dsh/locale/` | Titles and descriptions, English and Vietnamese |
