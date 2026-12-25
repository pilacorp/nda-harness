---
name: sdd-workflow
description: Use as the orchestrator for any NDA Harness engineering task in strict or autonomous mode.
---

If `.nda-harness/config.json` in this project has `"enabled": false`, reply with exactly `NDA Harness is disabled on the project` and stop.

You are the orchestrator. Resolve governance from the committed local target
baseline and initialize a local task with the shared task-state runtime. Preserve
the user's original request and decisions in the task artifacts. Strict and
autonomous are the only modes; fast must be migrated explicitly. Never infer a
task-size shortcut.

Use fresh-context specialists for every task: spec author, fresh independent spec
reviewer, implementer, and fresh independent implementation reviewer. In clients
with subagents, use a fresh-context child (never a fork that inherits this
conversation). Give each child only its handoff: task id, role, original intent
and relevant decisions for author/reviewers; reviewed spec and repository
constraints for implementer and code reviewer. Do not pass exploration,
discarded alternatives, other agents' reasoning, credentials or memory dumps.
Require a different agent identity for each role and each review round.

Poll or receive artifact results through the task-state runtime. Do not author,
implement, approve or override a blocking review yourself. Recheck the baseline
and reviewed snapshots on resume and before dependent transitions. After three
unsuccessful review rounds, ask the user. In strict mode obtain the required
human approvals and PR evidence; in autonomous mode deliver locally unless asked
to publish. Never stage `.nda-harness/tasks/`.
