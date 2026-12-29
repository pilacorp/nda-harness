# Scenario matrix

Instruction checks inspect pack files and prompts. Behavioral evidence requires an executed command or isolated CLI observation. A prompt that describes a gate is not enforcement.

| ID | Scenario | Instruction check | Behavioral evidence |
| --- | --- | --- | --- |
| S-01 | Missing AC | Spec template requires AC IDs | Example/report cannot claim PASS without an AC row |
| S-02 | False Green | Verify skill says skipped or stale output is not a pass | `nda-verify` requires a fresh command |
| S-03 | Unavailable reviewer | Review skill retries once, then degraded self-review | No automated reviewer timeout is enforced by OpenCode |
| S-04 | Stale verification | Task report records command and result | Re-run tests after later edits |
| S-05 | Parallel readers | Explorer and reviewer are read-only subagents | Isolated `opencode debug agents` lists both as subagents |
| S-06 | Conflicting writers | Plan requires T3 worktrees and disjoint scopes | Sequential fallback is documented; pack has no lock manager |
| S-07 | Offline memory | Diagnose keeps coding usable without OpenViking | Missing `OPENVIKING_API_KEY` is a warning, not a hard stop |
| S-08 | Strict approval | Develop skill keeps explicit approvals in strict mode | Autonomous remains the pack default |
| S-09 | Consent and capture | README describes opt-in apply, uploaded tool output, and child session capture | Preview writes nothing; `--apply` is required before plugin staging |
| S-10 | Child session isolation | Reviewer prompt states plugin capture limits | Reviewer remains a read-only subagent; host-level capture is not proven isolated |
| S-11 | L1 whitespace EN/VI | Decision docs and L1 skill text | Loopback classifier fixture selects L1; live model obedience unverified |
| S-12 | L2 API pagination | Develop skill describes L2 | Loopback fixture or Jev L2 plus floor; live routing unverified |
| S-13 | L3 payment or privilege | Risk floor requires L3 | Local floor holds even if Jev returns L1 |
| S-14 | Vague login failure | Investigate then clarify | Plugin marks investigation; live question quality unverified |
| S-15 | Strict L1 | Strict mode independent of level | Approvals remain instructions |
| S-16 | Scope expansion | Reassess and promote | Local floor promotes auth expansion from L1 |

Live OmniRoute, T3, and OpenViking ACL scenarios stay in `docs/live-checklist.md`.
