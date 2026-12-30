# Update OpenViking memory or the OpenCode 2 NDA plugin

## Update memory for OpenCode 2 and DSH

For OpenCode, [verify the 2.x CLI](INSTALLATION.md#check-the-profile-and-install-opencode) first.
For existing OpenViking installations, back up the active client configuration
and follow [Memory defaults](INSTALLATION.md#memory-defaults). Enable recall
and capture, exclude tool results, and preserve explicit retrieval-only choices.
OpenCode 2 captures user prompts only under these settings. DSH also captures
assistant replies. Check old launcher overrides, restart the target client
and [verify writes and recall](INSTALLATION.md#verify-memory-across-sessions).
Restore the saved settings and restart to roll back. Existing server memories
remain. Stop here for a memory-only update.

## Update only the OpenCode 2 NDA plugin

Use this guide to update an **existing** `nda-decision` plugin for OpenCode,
including OpenCode launched by T3 Code or Orca. This release adds optional
[request-level model routing](opencode/docs/decision-plugin.md#request-model-routing).
For a new installation use [INSTALLATION.md](INSTALLATION.md). DSH, OpenViking,
OmniRoute and the OpenCode CLI have separate upgrade procedures.

## Request to give an agent

> Follow UPDATE.md in the trusted nda-harness checkout. Update the existing
> OpenCode NDA plugin used by my client. Back it up, preserve my providers,
> models, agents, memory settings and credentials, run the offline checks,
> reload the correct service and report the result and rollback path.
> Enable routing only if I explicitly request it.

To opt in, append **“Enable NDA routing for OmniRoute.”** To test real
inference, append **“Run the three live Railway probes using synthetic prompts.”**
Live probes send data to the configured services and may use paid quota.

## 1. Identify the installation and source

Perform the work in the target user's shell. Examples use Bash on macOS,
Linux or WSL. Do not use sudo, export credentials, print the whole configuration
or paste private logs. Keep other profiles and repositories untouched.

1. Identify the OpenCode executable and server used by the client. Inspect
   `HOME`, `XDG_CONFIG_HOME`, `OPENCODE_CONFIG_DIR`, `OPENCODE_CONFIG` and
   project overrides. For an isolated Go home, [reopen that exact profile](INSTALLATION.md#check-the-profile-and-install-opencode)
   before running the commands. If several profiles match and the target is
   ambiguous, ask which one to update.
2. Use the trusted checkout containing this guide. For a published update,
   fetch the requested release or `origin/dev` in a clean checkout. Preserve
   local work. Never reset a dirty checkout. Record the source revision and
   whether the plugin has uncommitted changes. A requested local build may
   contain files absent from HEAD. Both old and new packages can say `0.1.0`.
3. Run from the repository root. These examples assume the standard local
   plugin path. Resolve the actual registration relative to its config file
   before adapting paths for a custom installation.

```bash
set -euo pipefail
umask 077
command -v opencode
opencode --version | grep -E '^(opencode )?v?2[.]'
node --version
python3 --version
git rev-parse HEAD
git status --short -- opencode/plugins/nda-decision
SRC="$PWD/opencode/plugins/nda-decision"
CFG="${OPENCODE_CONFIG_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/opencode}"
DST="$CFG/nda/plugins/nda-decision"
CONFIG="$CFG/opencode.json"
MANIFEST="$CFG/nda-opencode-pack.manifest.json"
test -f "$SRC/lib/routing.mjs"
grep -q 'experimental.model.resolve' "$SRC/index.mjs"
test -f "$DST/index.mjs" && test -f "$CONFIG" || exit 1
node --test opencode/tests/*.test.mjs
python3 -m unittest opencode.tests.test_pack
```

The routing hook was verified on OpenCode **2.5.1**. Use Node.js 18+ and
Python 3. Check skipped CLI tests explicitly. If the source lacks the hook,
obtain the intended revision before writing. If the plugin is missing, follow
the installation guide instead. For JSONC or nonstandard paths use a
format-preserving edit and the actual resolved paths throughout.

In the OpenCode 2 `plugins` array, confirm exactly one active registration for `./nda/plugins/nda-decision`
(string or package object) and the intended `nda-orchestrator` agent.
Do not add a duplicate or replace an unrelated plugin. Reject symlinked targets and verify
ownership and local modifications. Compare existing plugin files against
the previous trusted revision or installation manifest. Preserve custom
changes and resolve conflicts before replacement. Do not overwrite files
changed by another process during the update.

## 2. Decide whether to enable routing

| Existing profile | Update behavior |
| --- | --- |
| Direct OpenCode Go | Keep Go model IDs, provider restrictions and classification settings. |
| OmniRoute with manual model selection or pack aliases such as `main` | Keep existing selections. The new hook leaves these requests alone. |
| OmniRoute with `nda-orchestrator` and `omniroute/implement` | Preserve current routing unless the user opts in or out. Check all three aliases before enabling. |

For an OmniRoute update, [fetch the current gateway IDs](INSTALLATION.md#fetch-omniroute-models)
and compare them with the target profile. Keep the user's existing choice
when available. The loop below checks only the three optional routing
requirements after discovery. It does not enumerate the gateway catalog.
Use the configured gateway and existing user credentials. Do not change
the endpoint or create an `auto` combo.

```bash
catalog="$(opencode models --standalone)"
for id in ask implement plan; do
  grep -Fx "omniroute/$id" <<<"$catalog" || printf 'Missing %s. Skip routing opt-in.\n' "$id"
done
unset catalog
```

If any alias is missing, skip the opt-in and complete the plugin
update independently. If classification is explicitly disabled, preserve
that choice and report the prerequisite. Do not enable remote classification
on a direct Go profile.

## 3. Back up and update only the plugin

Compare the trees first. If they already match and no settings need changing,
skip writes and proceed to verification. Keep a private backup outside the
checkout and outside plugin discovery paths. The manifest may contain
original configuration values.

```bash
BACKUP="$(mktemp -d "$HOME/.nda-opencode-backup.XXXXXXXX")"
cp -Rp "$DST" "$BACKUP/nda-decision"
cp -p "$CONFIG" "$BACKUP/opencode.json"
if [[ -f "$MANIFEST" ]]; then
  cp -p "$MANIFEST" "$BACKUP/nda-opencode-pack.manifest.json"
fi
printf 'Backup saved to %s\n' "$BACKUP"
```

**Managed profiles only.** If the manifest exists, validate it before writing
using [stage.py](opencode/scripts/stage.py). Confirm root 0 equals the resolved
profile directory. Each entry is `[rootIndex, relativePath, sha256, original]`.
Check every tracked file against its SHA-256 and reject unexpected roots,
symlinks, untracked collisions or modified files. Never bless an existing
mismatch by recomputing its checksum. Preserve every original value and all
project entries. If the manifest format differs, leave the profile intact
and report the mismatch.

**All profiles.** Wait for active work to finish before swapping files.
Use a sibling staging directory so the new entry point and its libraries
are installed together. Keep the old directory until verification succeeds.
Do not run the full pack installer over an existing profile.

```bash
STAGE="$(mktemp -d "$CFG/nda/.upgrade.XXXXXXXX")"
cp -Rp "$SRC" "$STAGE/new"
diff -qr "$SRC" "$STAGE/new"
for file in "$STAGE/new/index.mjs" "$STAGE/new"/lib/*.mjs; do
  node --check "$file"
done
diff -qr "$BACKUP/nda-decision" "$DST"
mv "$DST" "$STAGE/previous"
if ! mv "$STAGE/new" "$DST"; then
  mv "$STAGE/previous" "$DST"
  exit 1
fi
```

If enabling routing, edit **only the existing plugin entry** in the
`plugins` array. Convert a string to the object below or merge
`modelRouting` into the existing options. Preserve other fields and order.

```json
{
  "package": "./nda/plugins/nda-decision",
  "options": { "modelRouting": true }
}
```

Alternatively set `NDA_MODEL_ROUTING=1` in the environment that starts
the OpenCode server. Avoid configuring both. An explicit `NDA_MODEL_ROUTING=0`
overrides the option. `NDA_DECISION_ENABLED=0` or plugin `enabled: false`
disables classification and routing. The numbered-write guard remains active.

**Finish managed updates before reloading.** In a private temporary copy of
the manifest, update only the digests of replaced root-0 plugin files and
`opencode.json` if edited. Add an entry for a newly installed file such as
`[0, "nda/plugins/nda-decision/lib/routing.mjs", "<computed SHA-256>", null]`
using the actual digest of the installed bytes. Verify every entry again,
then atomically replace the manifest. Never create a manifest for a personal
installation. If any post-swap step fails, use the rollback below.

## 4. Reload and verify

```bash
diff -qr "$SRC" "$DST"
opencode debug agents --standalone | grep -F 'nda-orchestrator'
```

For the default background service, confirm `opencode service status` points
to the intended instance and run `opencode reload`. For a dedicated T3
server, reload its exact URL with `opencode reload --server "$SERVER_URL"`.
Restart the same launcher if environment variables changed. For standalone
Orca sessions, start a fresh session in the same profile. Avoid terminating
other sessions. Check plugin loading errors and confirm only intended files
changed. Confirm the original provider, specialist models, OpenViking capture
choice and other plugins are intact.

The Python suite includes `ModelRoutingCliTests` with a real CLI and a
loopback gateway. It tests the checkout in disposable profiles. It does
not prove that a running UI or live provider used the updated profile.

### Optional live verification

Use a scratch directory, a fresh session per row, disabled memory capture
and recall, and no tool approvals. Use synthetic prompts only. Run with
`opencode run --standalone --archived --agent nda-orchestrator --model omniroute/implement`
and append the quoted task plus “Routing test only. Do not perform the task,
call tools or delegate. Reply only ROUTE_OK.” Set `NDA_DECISION_DEBUG=1`
only for each probe. Inspect the primary request in authorized gateway
logs or a temporary read-only OpenCode HTTP hook. Record only alias, final
workflow level and status. Remove the observer afterwards.

| Synthetic task | Expected workflow | Primary model |
| --- | --- | --- |
| Fix a typo in a README heading | L1 | `ask` |
| Add pagination to the public list API with page size validation | L2 | `implement` |
| Change authorization checks for payment transactions | L3 | `plan` |

Check one classification per task. Low confidence or classifier failure
defaults to L2 subject to the risk floor. Compare the actual final level
with the request model. The CLI banner can still show `implement`.
A successful reply alone does not verify routing. Report an unobserved
alias as unverified. Never infer T3 or Orca UI success from CLI results.

## 5. Roll back and report

To disable routing alone, set `NDA_MODEL_ROUTING=0` in the launcher and
restart it, or revert the plugin option if no environment override exists.
For a failed upgrade, pause the target client, check for intervening edits,
move the failed plugin aside and restore the entire backed-up directory.
Restore the config and manifest only if changed by this update. Preserve
new user edits by reverting just the update's changes. Reload and verify
the old profile. Keep the backup private. Once verified, remove only the
temporary staging directory created above.

Report the source revision, profile path, backup path, files changed,
effective routing state, reload result, tests passed or skipped, live
observations and any remaining action. Exclude keys and prompt bodies.
