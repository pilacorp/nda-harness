# NDA Harness for DSH Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver a locally installable DSH plugin with the same engineering workflow as the OpenCode pack.

**Architecture:** Keep host-specific event mapping and permissions inside each adapter. Share policy, classifier and workflow assets from one source, materializing them into a self-contained DSH package at build time. Keep the existing OpenCode directory usable when copied alone.

**Tech Stack:** Node.js 24.9+, ES modules, Cordis, @deepseek-ai/dsh@0.4.0-rc.1, pnpm, node:test, Python unittest.

**Spec:** [DSH parity criteria](../specs/2026-12-28-dsh-parity.md)

## Global Constraints

- Work in nda-harness on dev. English documentation. Keep changes unstaged. No publication, push, account changes or modification of the real Desktop, CLI or OpenCode profiles.
- Use temporary HOME, DSH_HOME, XDG paths, synthetic credentials and loopback fixtures. Package downloads are allowed. No real model calls, remote memory writes or raw credential/config dumps.
- No restoration of the retired DSH implementation. Keep OpenCode v2.5.1, its 40 tests and isolated install/rollback contract intact. Keep the official OpenViking plugin separate.
- Complete all feasible tasks even if a single host feature is missing. Record the exact limitation and test the closest safe alternative. Keep review and permission claims proportional to proven enforcement.

## Review Focus

1. A retried or concurrent event must not classify twice or leak one session's decision into another.
2. An authentication change after a cosmetic fix must still reach L3 during an outage.
3. Inherited recall or child output must never become the remote classifier input.
4. A reviewer instructed to be read-only must not gain a write-capable tool via another role.
5. A clean installation must work outside the checkout without symlinks into the source tree.

### Task 1. Establish the DSH host contract (AC1, AC6)

**Files:** Create `dsh/package.json`, `dsh/index.mjs`, `dsh/tests/host.test.mjs`, `dsh/VERIFICATION.md`.

- [ ] Run `python3 -m unittest opencode.tests.test_pack` at repo root. Record baseline failures separately. Inspect published @deepseek-ai/dsh@0.4.0-rc.1 types, real plugin manifests and the official @openviking/dsh-memory-plugin@1.0.13 package as a structural reference. The installed macOS launcher supports version/help inspection. Do not install into Desktop.
- [ ] Write a temporary-profile host test that fails before the NDA bundle exists. Install the exact CLI in a temp directory. Check plugin discovery, activation, teardown and duplicate registration on reload. Use pnpm with the temporary web profile. Never run dump-config on Desktop.
- [ ] Implement the smallest loadable local package using the actual DSH metadata and peer dependencies. Record observed hook names, event ordering, IDs, cancellation and input/output shapes for prompt, context, tool calls, child creation and disposal. Verify candidate agent/pre-step and tools/pre-execute, tools/post-execute against installed types before use.
- [ ] Run `node --test dsh/tests/host.test.mjs`. Check a synthetic first model request using a local fixture where feasible. Preserve a repeatable command and sanitized evidence. A mock-only result must be labeled.

### Task 2. Share the decision engine and build a portable archive (AC1, AC2)

**Files:** Create `dsh/scripts/build.mjs`, `dsh/tests/package.test.mjs`, `dsh/.gitignore`. Consume `opencode/plugins/nda-decision/lib/`, `opencode/{agents,skills,commands,templates,vendor/superpowers}`.

- [ ] Test archive extraction into an unrelated temp directory. Assert all relative imports resolve, packaged assets and license exist, paths stay inside the archive, and no secret, local profile, tests, dependency tree or absolute checkout path is present. Run `node --test dsh/tests/package.test.mjs` and observe failure.
- [ ] Use the existing portable modules as the canonical shared core. Stage select, sanitize, risk, policy, jev and workflow through explicit build inputs. Keep OpenCode connection resolution private to OpenCode. Split host-neutral helpers only where needed. Avoid a second maintained copy or a top-level move that breaks standalone OpenCode staging.
- [ ] Make `node dsh/scripts/build.mjs` produce a local tarball under ignored `dsh/dist/` and print its path. Preserve upstream attribution. Use deterministic input selection and run the package test again. Test that the packed entry point loads with only host-provided dependencies.

### Task 3. Classify and inject workflow context (AC2)

**Files:** Create `dsh/lib/routing.mjs`, `dsh/tests/routing.test.mjs`. Wire `dsh/index.mjs`.

- [ ] Start with failing tests for S-11 through S-16, repeated and overlapping turns, cross-session isolation, sensitive content, mixed recall, follow-up escalation and strict mode. Count requests at a local HTTP fixture and inspect the payload for excluded inputs.
- [ ] Normalize events to {sessionId, messageId, task, agent, parentId, strict}. Implement a per-instance router with admit(event), beforeModel(event) and dispose(). Deduplicate in-flight work by session and user message. Inject once before the relevant model call. Bound caches and clean up on disposal. Keep only routing metadata after completion.
- [ ] Reuse shouldClassify, extractTask, classifyWithJev, decide and workflowInstructions. Accept explicit OMNIROUTE_BASE_URL and OMNIROUTE_API_KEY from trusted runtime configuration. Keep the coding provider unchanged. Preserve /v1/systemone normalization, HTTPS, redirect rejection, 20s default timeout, no retries, 0.80 threshold, L2 fallback then local risk floor. Skip remote inference for sensitive input. Never derive a destination from repository prompts.
- [ ] Verify `NDA_DECISION_ENABLED=0` disables classification only. Run `node --test dsh/tests/routing.test.mjs`. Assert payment/auth changes reach L3 even when Jev returns L1 or times out. Review and verification bypass classification.

### Task 4. Roles, skills and commands (AC3)

**Files:** Create `dsh/lib/workflow.mjs`, `dsh/tests/workflow.test.mjs`. Extend package asset mapping and entry point.

- [ ] Add failing tests for S-01 through S-08 and S-10. Check five roles, three entry points, templates and role-specific permissions. Ensure a reviewer cannot write through edit, shell or delegation. Verify child prompts do not contain unrelated transcripts or keys.
- [ ] Map the lead to nda-orchestrator and isolated DSH child roles to spec author, explorer, developer and reviewer. Use fresh child context for independent review. Register native commands where supported, otherwise expose discoverable skills and explicit prompt equivalents. Translate host-specific front matter and tool names. Do not carry over OpenCode-only model aliases.
- [ ] L1 uses inline intent, AC, plan and fresh tests without mandatory children. L2 adds a short spec, checklist and one independent code review. L3 adds detailed planning, independent spec and code review. Strict approvals apply at every level. Preserve reviewer retry then degraded reporting. Do not force a turn-stop loop.
- [ ] Run `node --test dsh/tests/workflow.test.mjs`. Distinguish workflow instructions from hard permissions. If read-only isolation cannot be enforced, avoid granting writable reviewers and document the gap.

### Task 5. Native read/write protection (AC4)

**Files:** Create `dsh/lib/tools.mjs`, `dsh/tests/tools.test.mjs`. Use `opencode/docs/numbered-write-guard.md` for the intended safety properties.

- [ ] Capture synthetic DSH read, edit and write observations. Test exact raw round trips, genuine numbered prose, CRLF, partial reads, truncation, stale files, other sessions, nested text and a contaminated replacement. Confirm failure before implementing supported protection.
- [ ] Normalize verified tool events, keeping bounded snapshots keyed by session and canonical file path. Reuse common checks when the formats match. Preserve raw or ambiguous outputs. Reject a proven contaminated mutation before execution with retry guidance. Never strip arbitrary numbers or modify source on rejection.
- [ ] Run `node --test dsh/tests/tools.test.mjs` and compare destination bytes. If DSH already returns raw source, prove it and exercise pass-through. Distinguish missing host hooks from a verified safe path.

### Task 6. Installation, coexistence and release evidence (AC1, AC5, AC6)

**Files:** Create `dsh/README.md`, `dsh/tests/install.test.mjs`; update `dsh/VERIFICATION.md`, `INSTALLATION.md`, `README.md`, `docs/architecture.md`.

- [ ] Test a fresh local tarball installation, repeat install, diagnosis and removal inside a disposable web profile. Assert unrelated settings and the selected model survive. Run with memory absent, with a compatible upstream plugin configured offline and with unavailable credentials. Check S-09 and S-10. Do not silently add a second OpenViking client or enable capture.
- [ ] Document exact tested build and profile commands, plugin enablement, version checks, role invocation, classifier configuration, recovery and uninstall. Separate desktop bundled launcher from npm CLI. Keep existing Go, manual endpoints, T3, Orca and upstream OpenViking guidance intact. Make installation steps usable by a setup agent.
- [ ] Run the commands below from the repo root and record pass, fail and skip counts. Include a matrix for S-01–S-16 and tool protection, with distinct columns for automated tests, real CLI and Desktop. Provide a manual Desktop checklist with synthetic prompts and no required uploads.
- [ ] Inspect changed paths for accidental archives, credentials and unrelated edits. Report files, tests, limitations and the local artifact path. Leave all changes uncommitted.

```sh
node dsh/scripts/build.mjs
node --test dsh/tests/*.test.mjs
python3 -m unittest opencode.tests.test_pack
git diff --check
git status --short
```
