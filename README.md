# NDA Harness

NDA Harness defines a shared development workflow for the internal team using Codex, Claude Code, Cursor, or another local coding agent. It combines spec-driven development (SDD), test-driven development (TDD), human review, and proposed CI merge gates.

The GitHub issue is the feature spec. The proposed harness helps the tech lead write, review, and revise its problem, users, outcome, scope, expected behavior, acceptance criteria, constraints, and open decisions. Supporting documents are linked when useful; no separate feature-spec document is required.

Developer work starts with that issue created by an authorized tech lead. In the default strict workflow, the developer submits an implementation-ready spec for human approval and merge, then ships code and tests in a second PR from the same issue-numbered branch. A repository can instead commit `"workflow_mode": "autonomous"` to `.nda-harness/config.json`, which keeps the same local spec, TDD and independent review sequence without a GitHub issue, owner sign-off, spec PR or credentials. `strict` and `autonomous` are the only workflow modes.

Bug fixes that restore established intended behavior use a shorter path. Record
`Type: bugfix` in the GitHub issue body when creating it and apply the `bug` label
when available. Verify the live issue classification and mirror it in the local
task, then reproduce and diagnose the defect,
add a failing regression test, and fix the code. No new spec or separate spec PR
is required before the fix. Update the related spec's behavior, acceptance criteria
and regression case in the same change before completion; if none exists, add a
concise behavior/regression spec. Code and spec receive human review together.
New requirements or unresolved conflicts with approved intent use the feature
workflow. See [the packaged workflow](pack/workflow.md#bug-fix-path).

Harness TDD uses focused unit tests in the code repository. QA owns integration and end-to-end verification; the harness does not require agents to build those test suites.

The proposed local hook set includes a Git `pre-commit` hook that chains the repository's own executable hook and blocks failing commits, alongside CI merge checks. The harness does not store or run a configured test command.

Optional Hindsight memory connects directly through each client's native MCP OAuth.
After the user authenticates in plugin details, agents recall and retain useful
sanitized context in one bank per project, shared across clients and equivalent
Git clones. Dev/staging/prod are labels within the bank. Clients own credentials;
provider and deployment configuration stays in the Hindsight server repository.

## Read first

Supported coding-agent setups require Superpowers, RTK, and Context7. Context7 supplies relevant public library/framework documentation; the Skills hub adds selectively loaded specialist instructions.

- [Architecture](docs/architecture.md): workflow, responsibilities, knowledge boundaries, evidence, enforcement, and pilot validation.
- [Setup guide](docs/setup-guide.md): initial project setup, Hindsight authentication, and the skill selection flow.
- [Installation](INSTALLATION.md): add the GitHub marketplace and install NDA Harness in Codex, Cursor or Claude.
- [Plugin operations](docs/plugin-operations.md): migration, project setup, optional memory, recovery and contributor builds.
- [Developer integration](docs/developer-integration.md): repository preparation, local agent setup, readiness checks, daily use, handoffs, and upgrades.
- [Skills hub](skills/catalog.md): UI/UX Pro Max, official Vietnamese document wording, Vietnamese tech writing, and Diagram Design. The local Jev helper selects them, or the running coding agent answers the same questions when no OpenRouter key is saved. Load only the returned bodies.
- [Skill selection](docs/skill-selection.md): personal OpenRouter key, Jev `typesafe/jev-1.14`, and the select/load commands.

Code stays in the developer's local repository for agent inspection. The existing Markdown/pgvector RAG supplies feature and architecture knowledge. Self-hosted Hindsight, using OpenRouter for LLM processing, provides each developer's personal memory, such as preferences and individual working notes; it is not an organization-wide source of facts.

Memory storage stays internal; processing sends relevant memory content through OpenRouter to the selected model provider. That OpenRouter credential stays on the Hindsight server. A developer's separate OpenRouter key, used only for Jev skill selection, stays in `~/.nda-harness/skill-selection/openrouter-key` and must stay out of Git.

## Graphify quick start

Graphify can index a checkout for code navigation. Use the standalone CLI today.
Harness-managed setup and background refresh are described in the
[Graphify integration spec](specs/graphify-integration.md).

With Python 3.10 or newer and `uv`, run these commands from the repository root:

```sh
rtk proxy uv tool install graphifyy
rtk proxy env GRAPHIFY_BACKEND=none graphify extract . --code-only
rtk proxy graphify query "where is project setup implemented?"
```

Run the extract command again after source changes. Keep `graphify-out/` local
and verify graph results against the source files before relying on them. See the
[upstream Graphify guide](https://github.com/Graphify-Labs/graphify) for other
installation methods and commands.

## Current phase

Phase 0 targets **Codex Desktop, Cursor IDE, and Claude Code Desktop on Apple
Silicon macOS**. This private repository supplies native marketplaces named
`nda-harness-internal`, each exposing the matching NDA Harness package at
version **0.0.16**, tracked from `main`. The
[marketplace spec](specs/internal-client-marketplaces.md), merged in
[PR #21](https://github.com/pilacorp/nda-harness/pull/21), extends the original
[plugin specification](specs/harness-plugins.md).

The shared package builder produces native plugins with full specialist and pinned
Superpowers skills, Context7 MCP, trusted startup bootstrap, five context operations,
and project Git protection. On entry, the agent runs `nda-setup`, which asks for no
test command; `.nda-harness/config.json` is committed project configuration
and `.nda-harness/profile.json` is the local memory record.
Task records stay local in Git-ignored `.nda-harness/tasks/`, with shared assets
remaining in the plugin.

Install from GitHub using the [Codex](INSTALLATION.md#codex),
[Cursor](INSTALLATION.md#cursor-ide), or
[Claude Code](INSTALLATION.md#claude-code-and-the-desktop-code-tab) guide.
The installation guide targets `main`. The guide also covers private
access, updates, one-time migration from uploads/local plugins, and release generation.
All three `packages/nda-harness-<client>` directories and root catalogs are
generated from canonical sources. [Marketplace evidence](docs/compatibility/internal-client-marketplaces.md)
separates tested native CLI behavior from pending Desktop, Cursor provider and
authentication checks. Hindsight is optional; its HTTPS endpoint is packaged.
Local OAuth testing uses an explicit loopback-only exception.

Earlier `bin/nda-harness`, installer and CLI trial reports remain development
history; they are excluded from generated plugin runtimes and are not the plugin
installation path. No public marketplace release or complete desktop support claim
is made by the automated tests.
