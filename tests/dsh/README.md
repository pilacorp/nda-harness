# DeepSeek Harness plugin tests

Default logic tests for `plugin/dsh/`. They need no DeepSeek Harness installation and no network.

Run the default suite from the repository root with Node 20+:

```sh
node tests/dsh/host-logic.test.mjs
node tests/dsh/client-logic.test.cjs
node tests/dsh/freshness.test.cjs
node tests/dsh/root-resolution.test.cjs
node tests/dsh/ux-audit.test.cjs
node tests/dsh/status-glyph.test.cjs
node tests/dsh/row-layout.test.cjs
node tests/dsh/polling-chain.test.mjs
node tests/dsh/refresh-control.test.cjs
node tests/dsh/refresh-close-local.test.mjs
node tests/dsh/drift-warning.test.cjs
node tests/dsh/mcp-servers.test.mjs
node tests/dsh/workflow-tools.test.mjs
node tests/dsh/workspace-follow.test.mjs
node tests/dsh/ov-memory.test.mjs
node tests/dsh/level-policy.test.mjs
node tests/dsh/context.test.mjs
node tests/dsh/delegation.test.mjs
node tests/dsh/worktree-manager.test.mjs
```

Probe and benchmark files live under `tests/dsh/optional/` and are not part of the default suite.
Invoke them separately from the repository root:

```sh
node tests/dsh/optional/probe.test.mjs
node tests/dsh/optional/probe-lifecycle.test.mjs
node tests/dsh/optional/probe-mcp.test.mjs
node tests/dsh/optional/probe-policy.test.mjs
node tests/dsh/optional/probe-worktree.test.mjs
node tests/dsh/optional/benchmark.test.mjs
```

Client tests load helpers from `client.js` by function names. They do not slice the browser bundle on comment banners.
