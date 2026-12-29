# Railway staging documentation plan

**Goal** Give NDA Harness developers a verified OpenCode setup for the Singapore staging stack as of 2026-12-28. Use the working tree on dev (bba4fe5 plus pending documentation edits). Preserve existing work. Keep docs in English.

## Implementation sequence

1. Compare the current README, INSTALLATION, architecture and OpenCode guides with the checked-in provider template, env example, decision plugin, verification notes and tests. Use the observed deployment below for staging facts. Do not change runtime defaults or active profiles.
2. Update the OpenCode setup and add a concise linked staging reference. Link it from relevant entry points. Show the two distinct configurations, the private user key location, precedence, restart and rollback. Use illustrative placeholders only. Update the documented endpoint examples in opencode/templates/env.example and only matching documentation assertions in opencode/tests/test_pack.py. Leave historical evidence and unrelated fixtures intact.
3. Describe trust boundaries, migration limits and smoke checks. Keep historical verification dated and separate from current observations. Avoid duplicate setup instructions or claims that every client switched. Keep prior edits, historical plans, generated artifacts and other repositories untouched.
4. Validate local links and anchors, search active guidance for stale endpoints, run relevant offline tests and git diff --check. Report changes and actual results. No commit, staging, publishing, profile edits, external API calls or infrastructure changes.

## Evidence and acceptance criteria

- Railway Singapore staging runs OmniRoute 3.8.55, Redis 8.6.5-alpine (private), OpenViking v0.5.10. CMC remains intact. The live copy was a point-in-time migration without continuous sync or a coordinated write freeze. Old raw logs are archived. Never publish keys or VM details.
- OpenCode v2.5.1 live profile uses @omniroute/opencode-plugin-v2 with root https://omniroute-staging-7fc631a7.up.railway.app and omniroute/implement. Keep separate from pack's built-in OpenAI-compatible provider (OMNIROUTE_BASE_URL ending in /v1, alias main maps via OMNIROUTE_MODEL_MAIN). No duplicate providers. Do not infer other combo IDs.
- Official @openviking/opencode-plugin@2026.12.25 uses https://openviking-staging.up.railway.app without /v1. Check OPENVIKING_URL overrides and shared ~/.openviking/ovcli.conf (0600). Per-user key only. Explain that shared clients may also be affected.
- Observed HTTPS health 200 on /healthz and /health, anonymous protected routes 401, authenticated /v1/models and OpenViking /api/v1/fs/ls?uri=viking:// returned 200, chat and SSE worked, standalone OpenCode returned RAILWAY_OK. This does not prove end-to-end memory capture, large payload performance, a production cutover, or a second one-click template deployment. No unverified monitoring or availability claims.
