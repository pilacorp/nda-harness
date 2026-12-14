# NDA Harness

Spec-driven development for GitHub-based work. Shows the GitHub issues assigned to you, in the repositories your workspace
contains, as the unit of work. Pressing one opens a detail tab in the right
sidebar with its developer spec rendered inline, the spec's pull request, its
reviewers and checks, and the stage recorded in the local task record.

## Where it appears

- **Issues** sits in the conversation header beside *Chat* and *Trajectory*. It
  is the management surface: every assigned issue in the workspace, open ones
  first and recently closed ones after, each with its repository, spec file,
  stage and status.
- **The right sidebar** holds one issue's detail: the spec rendered inline, its
  pull requests with reviewers and checks, and the recorded stage. It opens by
  pressing an issue in the Issues tab or in the Session panel.
- **The Session panel** keeps a short glance of the same issues while you work
  in Chat, so switching tabs is not required to see status.

## The two halves

This plugin has a Host half and a Client half, because the browser cannot reach
GitHub.

- The **Host half** runs in the DeepSeek Harness application process. It finds
  the repositories in your workspace, asks GitHub through the `gh` CLI already
  signed in on this machine, and writes the answer to a cache file.
- The **Client half** runs in the page. It reads that cache, reads the specs and
  task records from the checkout, and draws the panel and the detail tab.

## Requirements

The GitHub CLI (`gh`) must be installed and signed in: the Host half runs
`gh api graphql` and nothing else. Without it the panel still lists the issues
your specs name, marked as local only, and tells you the sign-in command.

## What it reads

| Source | Used for |
| --- | --- |
| `gh api graphql` | Assigned issues, their pull requests, reviewers, checks |
| `.git/config`, `.git/HEAD` | Which repositories the workspace holds, and their branches |
| `docs/sdd/*.md`, `specs/*.md`, `docs/superpowers/specs/*.md` | The developer spec of an issue |
| `.nda-harness/tasks/*.md` | Stage, task type, and next action |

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
