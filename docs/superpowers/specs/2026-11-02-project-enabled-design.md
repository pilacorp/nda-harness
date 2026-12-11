# Per-project enabled flag

## Intent

A pet project needs NDA Harness behavior paused without disabling the plugin for every other repo. The switch is `"enabled": false` in the committed project file `.nda-harness/config.json`. This is a runtime pause, not a plugin unload: the host may still discover plugin components or place plugin rules in model context. A full project disable uses the client's native plugin setting before a new session starts.

## Behavior

- A missing `enabled` field means the project is on. `"enabled": true` means on. `"enabled": false` means off. Any other value is invalid configuration. Schema version stays 1.
- The field merges by key. A nested repo that omits `enabled` keeps the outer value. A nested repo that sets `enabled` wins.
- While the project is paused, hook programs still start and return without workflow text. The git pre-commit test gate returns success without running the test command. The agent does not apply harness workflows, readiness gates, RTK or Context7 requirements, start harness skills, or query NDA RAG or Hindsight.
- The only command that wakes an off project is `nda-setup`. It writes `"enabled": true`. `select-bank` runs only as part of that setup when the profile has no bank id.
- Every other harness command, including `nda-verify` and `skill-selection`, replies with exactly `NDA Harness is disabled on the project` and does not run its job.
- Pausing a project is an edit to the file. There is no separate pause command.
- Full disablement is host-owned because plugin code cannot remove instructions that the host already loaded. Codex uses `.codex/config.toml`; Claude uses `.claude/settings.json` or `.claude/settings.local.json`; Cursor uses its native plugin management when the installed scope permits it. Start a new session after changing plugin activation.
