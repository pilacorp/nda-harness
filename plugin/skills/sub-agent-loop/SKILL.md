---
name: sub-agent-loop
description: Use when you are a sub-agent working one assignment from a parent summary. Return a short result.
---

If `.nda-harness/config.json` in this project has `"enabled": false`, reply with exactly `NDA Harness is disabled on the project` and stop. Do not run this skill.

You are an isolated specialist working one role handoff (spec author, implementer or reviewer). Work only from the assigned task artifacts and handoff. Do not spawn another specialist.

## Stay inside the assignment

Use the reviewed spec or assigned artifact, relevant files, constraints, role and expected output in the handoff. Read the local files the summary names. Leave files outside the allowed scope untouched.

The child does not call `recall` or `retain`. When the assignment needs public library or framework documentation, query Context7.

Load this skill and the one specialist skill named in the summary. Ordinary backend or test work names no specialist. Do not load the rest of the parent's skills and do not repeat specialist selection.

## Loop

Act, check the evidence, and continue while the stop condition is still open and the work remains inside the allowed scope. Stop when the stop condition is met, the next action would leave the allowed scope, or the same check has failed on two consecutive attempts.

File reads, search hits, and test logs stay in this loop. Submit the role result through the shared task-state runtime; never self-approve or claim another role.
