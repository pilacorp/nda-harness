# Developer integration

Use [plugin installation](../INSTALLATION.md) for Codex Desktop, Cursor IDE, or
Claude Code Desktop. The approved [spec](../specs/harness-plugins.md) is the
phase-0 delivery contract. No released CLI migration is required.

Each plugin includes the same engine, workflow and full skill assets. Superpowers
is pinned and bundled; RTK bootstraps under native trust controls; Context7 is a
native MCP registration. Python 3.9+ and Git must be on the GUI client's PATH.
Initial support is Apple Silicon macOS.

On project entry run session-bootstrap. A missing `.nda-harness/config.json` or
`.nda-harness/profile.json` means running `nda-setup`, which asks for no test
command. Pending configuration blocks dependent implementation; diagnostic
conversation stays available. Commit `.nda-harness/config.json`. Keep
`.nda-harness/profile.json` and task records local. Every clone activates its
local composed pre-commit hook; the wrapper chains the repository's own executable
pre-commit hook, and a failure there still blocks the commit. Readiness does not
depend on a test command. Shared policy and skills stay in the plugin.

Use nda-verify before dependent work, especially during Cursor asynchronous startup.
Trust/installing/failed/pending states never imply ready. Use nda-setup to recover.
Verification does not repair, run tests or access memory content.

Read full packaged policy/workflow and applicable repo instructions. Developer work
needs the authorized tech-lead issue and a matching, approved developer spec before
behavior-change implementation. Strict mode requires a spec merge. A repository can
instead commit `"workflow_mode": "autonomous"`, which keeps the same local spec,
TDD and independent review sequence without a GitHub issue, owner sign-off, spec PR
or credentials; `strict` and `autonomous` are the only modes. The owner can
explicitly authorize exceptions.
Hooks never authenticate roles or grant approvals.

Use task-prepare with an explicit task record, role and stage, then focused unit
Red → Green → Refactor and human review. Use context-refresh after relevant changes
and before dependent transitions. Verify live issue content and workflow approval
evidence; fingerprints cannot detect remote edits. Material behavior changes require
owner reconciliation and renewed specification review.

Before compaction/handoff update `.nda-harness/tasks/` with revision, stage, evidence
references, unresolved decisions and next action. Run context-checkpoint. On resume
or switching clients use context-resume and reconcile the current checkout/task.
Do not reconstruct authority from transcripts, branch names or memory. Explicit
skills remain the fallback for missing, disabled or delayed native hooks.

Specialist skills are selected by the local Jev helper. When no OpenRouter key is saved, that helper gives the same questions to the coding agent already running the session and stores the answer as `local-agent`. Run `selection-setup` in a local terminal on each client when a key is available. The OpenRouter key is one file at `~/.nda-harness/skill-selection/openrouter-key`, shared by Codex, Cursor, and Claude, and ignored by Git. Use `selection-migrate` once when an older Keychain item remains. A later client can answer no when asked to replace the saved key; that keeps the key and finishes setup. That terminal, and `selection-verify` in a terminal, answer with a sentence, not JSON. Daily agent use goes through the local `nda-harness-jev` MCP tools `select_skills`, `record_selection`, `load_selected_skills`, and `selection_verify`; ordinary shell restrictions remain active. Terminal setup remains separate. On confirmed MCP outage, report `jev_mcp_unavailable` and use the verified installed catalog for local-agent selection. See [skill selection](skill-selection.md). This key is not the Hindsight server key, and selection does not grant approval.

Hindsight is optional. Authenticate from plugin details using native MCP controls;
no provider settings or credentials belong in the harness. After authentication,
hindsight-memory uses the bank id stored in `.nda-harness/profile.json`. Setup
stores the id chosen on the Hindsight bank page. Clients on the same checkout
share that profile; dev/staging/prod are labels in that bank, with dev the default. Never
retain credentials or private logs. Outage permits available default client memory
without fabricated saves or automatic fallback-content synchronization later.

See [implementation evidence](compatibility/harness-plugin-implementation.md) for
executed runtime checks and remaining native UI/trust/expiry validation. Previous
[CLI integration guidance](compatibility/cli-developer-integration-historical.md)
is historical planning, not current installation instructions.
