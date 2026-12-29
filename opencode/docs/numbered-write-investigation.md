# Numbered file content in OpenCode writes

Investigation on 2026-12-28 using OpenCode 2.5.1 and the OmniRoute implement combo. The key finding is that decorated file text already occurs in the incoming write arguments. The local writer preserves those bytes.

## Evidence

OpenCode session exports showed four completed writes with a read header and numbered lines. Tool positions below are zero-based among tool calls. Hashes are SHA-256 prefixes of the exact UTF-8 write argument.

| Pilot | Tool position | File | Digest | Evidence |
| --- | ---: | --- | --- | --- |
| Full workflow | 4 | test_labels.py | 84d9124355d4 | Entire preceding read result plus an insertion |
| L2 | 26 | test_labels.py | 009f30e9e7c1 | One replaced line of the decorated read result. Digest matches the failed run |
| L2 | 46 | Task report | 9c88e226ef54 | One replaced line of the decorated read result |
| L1 | 11 | test_labels.py | 87d453a0f37e | Entire preceding read result plus an insertion. Digest matches the SyntaxError run |

The exported tool name was write in all four cases. A failed StrReplace call was not observed at the OpenCode tool boundary. Final pilot files were already restored.

## Isolation and reproduction

1. In an isolated OpenCode home without T3 or user plugins, use a local OpenAI-compatible fixture that requests read on a synthetic seven-line Python file. The response begins with a Read file header followed by numbered lines.
2. Return a write containing raw source plus a method. Repeat with the rendered read text plus the same method. In both cases the write argument digest equals the on-disk digest.
3. To isolate upstream behavior, submit only synthetic chat messages and the read/write tool schemas directly to OmniRoute chat completions. Ask for a read followed by a StrReplace append to the class. Respond to each read request with either raw source or OpenCode's displayed text. Inspect the returned write arguments without executing them.
4. The raw case returned valid source. The numbered case returned the displayed header and line numbers in write.content. Both reported provider cu and model deepseek-v41-flash-1017. With edit also available, one numbered input instead elicited edit. This is a path-dependent reproduction, not a failure rate estimate. The original pilots recorded the combo alias only.

## Likely boundary and next steps

The public OmniRoute Cursor bridge at revision 1644dcc888f310047d4938f003ea535579475485 forwards read text to encodeExecReadSuccess and passes event.fileText to the client's write tool. See [session handling](https://github.com/cheaper-inference/OmniRoute/blob/1644dcc888f310047d4938f003ea535579475485/open-sse/services/cursorSessionManager.ts#L219-L260), [read encoding](https://github.com/cheaper-inference/OmniRoute/blob/1644dcc888f310047d4938f003ea535579475485/open-sse/utils/cursorAgentProtobuf/execResults.ts#L291-L339) and [write mapping](https://github.com/cheaper-inference/OmniRoute/blob/1644dcc888f310047d4938f003ea535579475485/open-sse/executors/cursor/builtinToolBridge.ts#L544-L570). Production revision and internal Cursor transformations were not verified.

Prefer an upstream fix at the read boundary. Validate path, range, sequential numbering, completeness and truncation. Never synthesize a full rewrite from partial output. Locally, reject suspicious writes before disk mutation when they reproduce a recent rendered read of the same file. Require a clean retry. Never strip arbitrary numeric prefixes from user content. Test legitimate numbered prose, nested numbered content, mixed line endings, partial reads, unrelated paths and clean writes.

The local follow-up kept OmniRoute unchanged and added the OpenCode plugin guard documented in `docs/numbered-write-guard.md`. Isolated OpenCode 2.5.1 runs confirmed that `execute.after` can replace the outbound read result and that a thrown `execute.before` error leaves original file bytes intact.
