# Numbered-write guard

Local OpenCode 2.5.1 protection in the existing `nda-decision` plugin. It does not change OmniRoute, OpenViking, or decision routing.

## Observed host boundary

On OpenCode `v2.5.1`:

- Native tools are `read`, `write`, and `edit`. There is no `StrReplace` tool at the OpenCode boundary.
- `read` input uses `path`, optional `offset` and `limit`.
- A successful text read returns decorated display text:

```text
Read file /abs/path/sample.py, lines 1-2
1: def add(a, b):
2:     return a + b
```

- The same result also carries raw range text in `result.output.content`.
- `ctx.tool.hook("execute.after")` can replace `event.result`. Isolated CLI runs showed that replacement is what the next model request receives.
- `ctx.tool.hook("execute.before")` can throw. Isolated CLI runs showed a rejected `write` or `edit` leaves the original file bytes unchanged. The model sees the thrown retry message.

## Behavior

After a completed `read`:

1. Record a bounded in-memory snapshot of the decorated display for that path.
2. Supply raw source to the model only when all of these hold:
   - OpenCode `Read file` header is present and sequential
   - header path matches the requested path
   - displayed range matches `offset` / result range
   - result is not truncated
   - `result.output.content` matches the displayed lines, including CRLF and trailing-newline handling
   - the read is complete and matches the current file byte for byte
3. Keep the display header on partial and truncated reads. Cached reads are scoped to one session.
4. Never strip genuine numbered text. A file whose source is `1: genuine numbered prose` is supplied unchanged after a proven read.
5. Directory, media, oversized-line, stale, and mismatched reads stay decorated.

Before `write`, `edit`, or `patch`:

- Block content that reproduces the same file's decorated read, including the three pilot shapes: the full decorated read, the decorated read plus an insertion, and a one-line replacement of the decorated read.
- Do not block clean source, legitimate numbered prose, nested numbered strings, or writes to unrelated files.
- Throw retry guidance. Do not silently rewrite uncertain content.

The guard runs for child sessions and when `NDA_DECISION_ENABLED=0`. Classification hooks stay off in that case. Raw source is not written to plugin storage. The in-memory cache is bounded by session count, reads per session, snapshot size, and total characters.

## Limits

- Truncated reads stay decorated. The write guard still records that decorated snapshot.
- A write is blocked only when it matches the same file's decorated read or an OpenCode `Read file` header for that path. Unrelated numbered text is left alone.
- `patch` is covered only when the patch text itself contains the decorated read. Native `write` and `edit` are the paths observed in the pilots.
- The model can still ignore retry guidance and try another tool. Disk mutation through a rejected native write/edit does not occur.
- Live OmniRoute/Cursor transformations remain unverified. This guard is local to OpenCode.

## Install and rollback

The guard ships inside `nda-decision`. Isolated setup stages it with the rest of the plugin. Disable decision routing with `NDA_DECISION_ENABLED=0`; the numbered-write guard stays active. Full rollback is `remove.sh --apply` on the same isolated home and project. Do not apply this pack to the active profile.
