# Live checklist

Use authorized test accounts and synthetic content only. Do not upload private conversations or code. Do not publish.

| ID | Step | Expected | Observed |
| --- | --- | --- | --- |
| L-01 | T3 selects `omniroute/main` | Model appears after Refresh provider status | UNVERIFIED: needs T3 + live OmniRoute |
| L-02 | Tool call through OmniRoute | Gateway log shows the routed request | UNVERIFIED: needs live OmniRoute logs |
| L-03 | Child task through OmniRoute | Subagent request also routes through the gateway | UNVERIFIED: needs live OmniRoute logs |
| L-04 | Force OmniRoute failure | Request fails; no direct provider fallback | UNVERIFIED: needs live OmniRoute |
| L-05 | Superpowers skill load | `test-driven-development` loads in a live session | UNVERIFIED: needs a live model session |
| L-06 | OpenViking user key | Bundled MCP authenticates; shared repository search works | UNVERIFIED: needs authorized user key and staging |
| L-07 | Private marker isolation | Owner sees marker across sessions; other user does not | UNVERIFIED: needs two authorized test users |
| L-08 | Invalid OpenViking key | Coding still works | UNVERIFIED live; offline diagnose covers missing key |
| L-09 | Child session capture | Reviewer/developer child sessions may upload unless skip is set | UNVERIFIED live; isolation is permission-limited |
| L-10 | Personal memory across sessions | After commit and server Personal memory policy extraction, a later session recalls a synthetic marker | UNVERIFIED: needs authorized user key, VLM extraction, and two sessions |
| L-11 | Disable and rollback | `remove.sh --apply` restores the original isolated config and stops pack plugin staging | UNVERIFIED live; offline rollback tests cover isolated homes |
| L-12 | Decision plugin live classify | `/develop` whitespace fix calls System One once and injects L1 | UNVERIFIED: needs live OmniRoute System One |
| L-13 | T3 plain prompt fallback | Plain coding prompt is classified; `/review` is not | UNVERIFIED: needs T3 + OpenCode session |
| L-14 | Classifier fallback | Missing key or timeout uses L2 unless risk floor requires L3 | UNVERIFIED live; offline fixture covers missing key and timeout |
| L-15 | T3 pilot metrics | Record duration, classifier calls, subagent count, artifacts, Red/Green, verdict provenance | UNVERIFIED: live rollout is separate |
| L-16 | Numbered-write guard | Isolated CLI already blocks decorated writes; live OmniRoute sessions must not persist `Read file` headers | UNVERIFIED: needs live OmniRoute + OpenCode |

Record gateway request IDs and model IDs. Never paste API keys.
