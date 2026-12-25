# <Explicitly selected task>

Task ID: <local slug>
Workflow mode: <strict or autonomous>
Type: <feature or bugfix>
Issue: <published issue URL in strict; optional in autonomous>
Spec: <repository documentation path when promoted, otherwise local task spec>
Target baseline: <target branch and committed revision>
Revision: <current Git HEAD>
Stage: <recorded stage; never inferred approval>
Evidence: <review/test artifact references or explicitly no executed tests yet>
Next action: <next permitted action>

## Context and prerequisites

<Role, checkout identity, policy/profile/release references, committed baseline
mode and revision, and governance references. For strict features record human
spec approval and merged spec PR. For strict regressions record the live issue
classification and independent regression-spec review. For autonomous, no GitHub
approval or PR is required.>

## Artifacts and completed work

<The shared state lives in `.nda-harness/tasks/<task-id>/` with `intent.md`,
`spec.md`, review reports, `plan.md` and `verification.md` as applicable. Record
role/run separation, selected specialist skills, source revisions and test evidence.>

## Documentation and unresolved decisions

<Doc impact, blockers, risks, remaining work and genuine user clarifications.
Never include transcripts, credentials, memory dumps or fabricated approvals.>

Keep this record local under Git-ignored `.nda-harness/tasks/`; never stage or
force-add task artifacts. The committed `.nda-harness/config.json` holds project
configuration. Native hooks never write task state or grant approval.
