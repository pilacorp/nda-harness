# Install NDA Harness

## OpenCode 2 and T3 Code

The pack in `opencode/` is opt-in and stages into an isolated home. It never edits the
active OpenCode profile. Preview writes nothing; `--apply` is the consent step, and it
is also the opt-in consent for automatic OpenViking capture.

1. Install OpenCode 2.0.18 or newer. The pack was checked on `2.5.1`.
2. Preview the staged files. Use a throwaway home and project, never your real home:

   ```sh
   opencode/scripts/setup.sh --home /tmp/nda-oc-home --project /tmp/nda-oc-project
   ```

3. Apply when the preview lists only pack files:

   ```sh
   opencode/scripts/setup.sh --apply --home /tmp/nda-oc-home --project /tmp/nda-oc-project
   ```

4. Download the official OpenViking plugin into that same isolated home, then start
   OpenCode with the matching `HOME`/`XDG_*` variables. The pack does not run
   `plugin add` itself, because that command can rewrite `opencode.json` and break
   rollback checksums. The exact commands are in
   [the pack README](opencode/README.md#setup-diagnose-remove).
5. Export the `OMNIROUTE_*` values from [env.example](opencode/templates/env.example), plus optional
   `OPENVIKING_*` values, into the environment that starts OpenCode. Keep them out of
   Git; setup writes no credentials. For the staging endpoints, follow the
   [OpenCode pack provider](docs/railway-staging.md#opencode-pack-provider) and
   [OpenViking](docs/railway-staging.md#openviking) settings.
6. Diagnose without printing secrets, then remove the pack with `remove.sh --apply`
   when you are done. The scripts refuse your real home.

For T3 Code, install it, enable OpenCode under **Settings -> Providers**, and let T3
inherit the OpenCode process environment. The model catalog should then list only
`omniroute/*` aliases. See [the pack README](opencode/README.md#t3).

This path is verified offline, with isolated CLI checks against OpenCode `2.5.1` and a
limited live T3 pilot on one behavior change. It is not a general support claim for T3
or for the active profile. [VERIFICATION.md](opencode/VERIFICATION.md) lists what was
observed on 2026-12-28 and what remains unverified. The separate
[Railway staging reference](docs/railway-staging.md) records the staging smoke checks
and the OmniRoute v2 plugin profile, which the pack does not install.
