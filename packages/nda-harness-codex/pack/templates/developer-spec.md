# <Feature or regression title>

Workflow mode: <strict or autonomous>
Feature issue: <published issue URL; required for strict features, optional otherwise>
Type: <feature or bugfix>
Consulted source revisions: <references>
Reviewed spec digest: <set by the shared task-state runtime after PASS>

<!-- In strict mode keep the Feature issue line as the first issue reference the
tooling reads. Do not imply approval; approvals belong to the task-state runtime.
Keep this document as short as possible while remaining unambiguous. -->

## Intent

<The user's problem and the smallest sufficient outcome, in clear English.
Explain why this change is needed without implementation detail.>

## Scope

<What is included. Name affected behavior, interfaces, configuration, data flow,
compatibility and recovery. Reuse existing patterns and components.>

## Non-goals

<Explicitly what we are not doing. Include tempting abstractions, future
extensibility, unrelated refactoring and edge cases outside the requested outcome.>

## Approach

<The simplest sufficient technical approach. Justify any new dependency,
abstraction or layer. Do not include a step-by-step implementation checklist.>

## Acceptance criteria

| ID | Observable result |
| --- | --- |
| AC-01 | <A testable outcome a reviewer and implementer can agree on> |

## Verification

<How each criterion will be demonstrated: unit, integration, manual evidence.
Name failure cases. Distinguish planned checks from executed evidence; a skipped
test is not passing evidence.>

## Decisions, risks and documentation

<Open user decisions, constraints, risks, rollback/recovery and documentation
impact. State unresolved questions instead of silently choosing scope.>

## Handoff

Local spec: `.nda-harness/tasks/<task-id>/spec.md`
Promoted documentation path (optional): <repository path or none>
Review and approval records: <task-state artifacts; never fabricated here>
Next action: <permitted workflow action>

The spec is the engineering contract. The reviewed document may be copied into
repository documentation when it has long-term value; private intent, reviews,
plans, verification logs and state must never be committed.
