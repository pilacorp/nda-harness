# Plan: <task>

## Approach

<Smallest sufficient change.>

## Write scope

<Files or directories this writer may change.>

## Parallel work

- Read-only explorers/reviewers may run together.
- Parallel writers need separate T3 worktrees and disjoint scopes.
- If isolation is unavailable, write sequentially.

## Test sequence

1. Observe a failing test for the expected reason.
2. Make it pass.
3. Refactor and rerun.
