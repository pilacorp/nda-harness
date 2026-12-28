---
name: nda-develop
description: Use when starting or continuing an NDA engineering task in OpenCode
---

# Develop

Default mode is autonomous. Strict mode keeps explicit approvals and is independent of level.

Follow the selected workflow from the `nda-decision` plugin when present. Otherwise choose the smallest safe level from the request and local risk floor.

## L1

1. Record the original request.
2. Write inline intent, AC, and a short plan.
3. For testable behavior, observe a failing assertion, make the minimal change, and rerun unchanged tests.
4. Self-review and run fresh targeted verification.
5. Do not launch a mandatory child, spec file, or report file.

## L2

1. Record the original request.
2. Write a short spec and checklist with stable AC IDs.
3. Implement directly or ask `nda-developer` once.
4. Run one independent `nda-reviewer` code review, then targeted and regression checks.

## L3

1. Record the original request.
2. Ask `nda-spec-author` for a spec with stable AC IDs and non-goals. Use `templates/spec.md`.
3. Start `nda-reviewer` on the spec while planning proceeds.
4. Ask `nda-developer` to implement with Superpowers TDD.
5. Run `nda-review` and `nda-verify`.

If the classifier is unavailable, use L2 unless the local risk floor requires L3. Investigate vague failures locally before asking. Ask only for consequential missing information. If scope expands, reassess and promote without repeating completed work. Never let a model lower a known risk floor.

Resolve Superpowers conflicts this way: keep TDD, debugging, and verification; skip Superpowers approval prompts in autonomous mode.

Do not claim that prompts enforce the workflow. CI remains authoritative for mandatory checks.

OpenViking capture is opt-in through pack apply. If memory is offline, continue the workflow locally.
