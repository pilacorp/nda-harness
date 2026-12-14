# DeepSeek Harness plugin tests

Logic tests for `plugin/dsh/`. They need no DeepSeek Harness installation and no
network: both run the plugin's own pure functions against a recorded GitHub
response.

Run them with any Node 20+ runtime, from the repository root:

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
node tests/dsh/drift-warning.test.cjs
```

Each prints one line per assertion and ends with `ALL … TESTS PASSED` or a
failure count; the exit status is not used, so read the final line.

| File | Covers |
| --- | --- |
| `host-logic.test.mjs` | Remote URL and `.git/config` parsing, branch from `HEAD`, spec-PR classification, the `Refs`/`Closes` issue join, the recently-closed window, and the polling tiers |
| `client-logic.test.cjs` | Issue row building from the cache, the derived status and its tone, and the Markdown renderer against a real spec |
| `freshness.test.cjs` | The "GitHub as of HH:MM" line: clock formatting, and when it adds how long ago |
| `ux-audit.test.cjs` | The UI rules this plugin must keep: state never carried by colour alone, aria labels, focus rings, list semantics, target size, reduced motion, theme tokens only |
| `status-glyph.test.cjs` | Each status renders a distinct, decorative SVG shape |
| `polling-chain.test.mjs` | The scheduler never stops: a cycle skipped because another was running still reschedules, and the pending request drains at once |
| `drift-warning.test.cjs` | The fingerprint-drift warning fires only for a real edit of the issue title or body, not for an assignment, label or comment |
| `refresh-control.test.cjs` | Manual refresh end to end: both halves agree on the command name, the handler awaits a real read and reports its outcome, and the button is disabled, announced and accessible while busy |
| `row-layout.test.cjs` | One issue per horizontal row: only the title flexes, metadata keep fixed columns, clipped text stays reachable, and narrow panels drop columns by importance |
| `root-resolution.test.cjs` | Finding the workspace root through `stat`, which refuses directories: a repository root, a parent folder of repositories with no top-level file, and an empty directory |
| `fixtures/gh-snapshot.json` | One recorded `gh api graphql` response for `pilacorp/nda-harness` |

The fixture's pull request bodies are reduced to their issue references alone, so
no prose from the repository's pull requests is stored here. It is a snapshot:
when the query in `plugin/dsh/index.js` changes, record a new one with that
query and keep the same trimming.

`client-logic.test.cjs` extracts the plugin's helpers out of `client.js` by
source markers rather than importing it, because the browser half is a module
loader bundle. If those tests stop finding their markers, the comment banners in
`client.js` moved.
