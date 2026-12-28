# Railway staging for OpenCode

Observed on 2026-12-28. This reference describes the Singapore staging stack on Railway
and how an OpenCode `v2.5.1` client connects to it. Each client is switched by hand. The
repository does not move any existing profile, and other clients may still use the CMC
deployment.

## Staging stack

| Service | Version | Client endpoint | Health path |
| --- | --- | --- | --- |
| OmniRoute | `3.8.55` | `https://omniroute-staging-7fc631a7.up.railway.app` | `/healthz` |
| OpenViking | `v0.5.10` | `https://openviking-staging.up.railway.app` | `/health` |
| Redis | `8.6.5-alpine` | None; private to the Railway environment | None |

Before changing a client, save its current endpoint settings and the matching
credentials in a private location outside Git. You need them for [rollback](#rollback).

## Choose one OmniRoute configuration

Both configurations publish the provider id `omniroute`. Use exactly one of them in a
profile.

| | OmniRoute v2 plugin | OpenCode pack provider |
| --- | --- | --- |
| Where it is used | Observed live OpenCode profile | Isolated home staged by `opencode/scripts/setup.sh` |
| Provider source | `@omniroute/opencode-plugin-v2` in `plugins` | `providers.omniroute` with `@opencode/ai/providers/openai-compatible` |
| Endpoint | `options.baseURL`, the gateway root | `OMNIROUTE_BASE_URL`, the gateway root plus `/v1` |
| Model | `omniroute/implement` | `omniroute/main`, mapped by `OMNIROUTE_MODEL_MAIN` |
| Credential | Key connected in OpenCode | `OMNIROUTE_API_KEY` in the process environment |

### OmniRoute v2 plugin

The observed live profile uses this plugin in `~/.config/opencode/opencode.json`. The
pack does not install it. The relevant entries are:

```json
{
  "model": "omniroute/implement",
  "plugins": [
    {
      "package": "@omniroute/opencode-plugin-v2",
      "options": {
        "providerId": "omniroute",
        "baseURL": "https://omniroute-staging-7fc631a7.up.railway.app"
      }
    },
    "@openviking/opencode-plugin@2026.12.25"
  ]
}
```

Keep the package name unversioned. The [decision plugin](../opencode/docs/decision-plugin.md#classifier)
finds the stored connection only through that exact name. Leave `providers.omniroute`
out of this profile. `implement` is the only combo recorded here; check the gateway
catalog before relying on any other model or combo.

Connect the OmniRoute key with `opencode auth login` or the Connect action in the model
picker. The plugin looks for a key in this order:

1. The credential connected in OpenCode.
2. `apiKey` in the plugin options. Avoid this, because it stores the key in the config file.
3. `OMNIROUTE_API_KEY` in the environment of the OpenCode server process.

### OpenCode pack provider

Stage the pack in an isolated home as described in
[the pack setup](../opencode/README.md#setup-diagnose-remove). Then export these values
in the environment that starts that OpenCode process:

```sh
export OMNIROUTE_BASE_URL=https://omniroute-staging-7fc631a7.up.railway.app/v1
export OMNIROUTE_API_KEY=YOUR_OMNIROUTE_KEY
export OMNIROUTE_MODEL_MAIN='<gateway-model-id>'
export OMNIROUTE_MODEL_SMALL='<gateway-model-id>'
export OMNIROUTE_MODEL_SPECIALIST='<gateway-model-id>'
```

Replace `YOUR_OMNIROUTE_KEY` with your key and each `<gateway-model-id>` with an ID that
the gateway lists at `/v1/models`. The
`main`, `small` and `specialist` values in
[`env.example`](../opencode/templates/env.example) are example names only. See
[Models](../opencode/README.md#models) for what each alias does.

Setup keeps an existing OmniRoute plugin entry and any existing `providers.omniroute`
settings. Use a fresh isolated home so that the pack provider is the only OmniRoute
provider and reads `OMNIROUTE_BASE_URL`.

### Decision plugin precedence

The `nda-decision` classifier chooses its gateway separately from the model provider:

1. If `OMNIROUTE_API_KEY` is set, it uses that key with `OMNIROUTE_BASE_URL`.
2. Otherwise it uses the connected OpenCode credential with the HTTPS `baseURL` of
   `@omniroute/opencode-plugin-v2` in `~/.config/opencode/opencode.json`.

In the v2 plugin profile, leave `OMNIROUTE_API_KEY` unset, or set `OMNIROUTE_BASE_URL` to
the same gateway. Otherwise the classifier can target a different or missing endpoint.

## OpenViking

Both profiles use the official `@openviking/opencode-plugin@2026.12.25`. Set the server
root without `/v1`, and use only your own per-user key. Never use a ROOT or admin key.

Store the key privately in `~/.openviking/ovcli.conf`:

```json
{
  "url": "https://openviking-staging.up.railway.app",
  "api_key": "<your-openviking-user-key>"
}
```

Create the file with owner-only access before writing the key, and keep mode `0600`:

```sh
mkdir -p ~/.openviking
(umask 077; touch ~/.openviking/ovcli.conf)
chmod 600 ~/.openviking/ovcli.conf
```

Then edit the file privately. Keep any other settings it already contains. For the
isolated pack, `~` is the isolated home, for example
`/tmp/nda-oc-home/.openviking/ovcli.conf`.

### OpenViking precedence

By default the plugin resolves the URL and the key independently:

- URL: `OPENVIKING_URL`, then `OPENVIKING_BASE_URL`, then `url` in `ovcli.conf`, then
  `server.url` in `~/.openviking/ov.conf`.
- Key: `OPENVIKING_BEARER_TOKEN`, then `OPENVIKING_API_KEY`, then `api_key` in
  `ovcli.conf`, then the plugin settings in `ovcli.conf` and `ov.conf`.

Check for an `OPENVIKING_URL` override in your shell, in the environment T3 uses, and in
the background service (`opencode service get env OPENVIKING_URL`). Remove a stale
service value with `opencode service unset env OPENVIKING_URL`. If you set one value in
the environment, set the matching key there too, so that a new URL is not paired with an
old key:

```sh
export OPENVIKING_URL=https://openviking-staging.up.railway.app
export OPENVIKING_API_KEY=YOUR_OPENVIKING_USER_KEY
```

Replace `YOUR_OPENVIKING_USER_KEY` with your per-user key.

Also check these overrides:

- `OPENVIKING_CREDENTIAL_SOURCE=cli` ignores the environment values, and `env` ignores
  the files.
- `OPENVIKING_CLI_CONFIG_FILE` points the plugin at a different client config file.
- `OPENVIKING_MCP_URL` overrides the bundled MCP endpoint.
- When environment credentials are in use and no user key is found, the plugin can fall
  back to `server.root_api_key` in `~/.openviking/ov.conf`. Keep that file out of a
  client home.

`opencode/scripts/diagnose.sh` only inspects `OPENVIKING_URL` and `OPENVIKING_API_KEY`,
so it reports them missing when the values live only in `ovcli.conf`.

### Shared clients

`~/.openviking/ovcli.conf` is shared by every OpenViking client that runs under the same
home, including the `ov` CLI and other agent plugins. Changing it can switch those
clients to staging as well. To try staging from one OpenCode process only, leave the
shared file unchanged and export both environment values for that process, or use an
isolated home.

Queued writes in `~/.openviking/pending` do not record a server. They can replay against
whichever server is configured next, so check that directory before switching.

## Restart

OpenCode reads these settings when its server process starts.

- Start a new OpenCode process after changing config, environment or `ovcli.conf`.
- For the background service, run `opencode service restart`. Values exported only in
  your shell do not reach an already running service.
- For T3 Code, restart the OpenCode process T3 uses, then choose **Refresh provider
  status**.

## Rollback

1. Restore the previous OmniRoute `baseURL` or `OMNIROUTE_BASE_URL` and the credential
   that belongs to it.
2. Restore the previous `ovcli.conf` contents, keeping mode `0600`, and the previous
   `OPENVIKING_*` environment values.
3. Restart OpenCode as above.

`remove.sh --apply` restores only the files the pack staged. It leaves environment
variables, `ovcli.conf` and connected credentials alone. Data written to staging stays
on staging after a client rolls back.

## Trust boundaries

- OmniRoute receives model requests, including prompts and code sent to the model.
- OpenViking receives recalled and captured session content. Capture can include tool
  output and child sessions; see [Memory](../opencode/README.md#memory).
- Health paths answer without a key. Protected routes require one.
- Redis is reachable only inside the Railway environment.
- The staging copy includes credentials from the source deployment. Treat staging as
  holding real data, and use synthetic content for checks.
- Keys stay in the OpenCode credential store, the process environment or the `0600`
  `ovcli.conf`. Keep them out of Git, logs and command output.

## Migration limits

The staging data is a point-in-time copy taken while the source was running. There was
no coordinated write freeze and there is no continuous sync, so the two deployments can
diverge. CMC remains intact. Old raw logs are archived and are not shown as live logs.
This staging setup is not a production cutover.

## Smoke checks

Use an authorized key and synthetic content. Supply the key from the environment
without printing it.

| Check | Request | Expected |
| --- | --- | --- |
| OmniRoute health | `GET /healthz` on the OmniRoute root | `200` |
| OpenViking health | `GET /health` on the OpenViking root | `200` |
| Anonymous access | Protected routes without a key | `401` |
| OmniRoute catalog | `GET /v1/models` with your OmniRoute key | `200` |
| OpenViking listing | `GET /api/v1/fs/ls?uri=viking://` with your user key | `200` |
| Model output | A short chat request and a streamed (SSE) request | A reply |
| OpenCode | A standalone `opencode run --standalone` prompt on the configured model | The requested reply |

```sh
curl -s -o /dev/null -w '%{http_code}\n' https://omniroute-staging-7fc631a7.up.railway.app/healthz
curl -s -o /dev/null -w '%{http_code}\n' https://openviking-staging.up.railway.app/health
curl -s -o /dev/null -w '%{http_code}\n' https://omniroute-staging-7fc631a7.up.railway.app/v1/models
printf 'Authorization: Bearer %s\n' "$OMNIROUTE_API_KEY" |
  curl -s -o /dev/null -w '%{http_code}\n' -H @- https://omniroute-staging-7fc631a7.up.railway.app/v1/models
printf 'X-API-Key: %s\n' "$OPENVIKING_API_KEY" |
  curl -s -o /dev/null -w '%{http_code}\n' -H @- 'https://openviking-staging.up.railway.app/api/v1/fs/ls?uri=viking://'
```

The authenticated examples assume the keys are in the current shell's environment. If
you normally keep them in the credential store or `ovcli.conf`, load them into a
temporary subshell for the check.

## Observed results and limits

On 2026-12-28 the checks above returned the expected status codes, chat and SSE worked,
and a standalone OpenCode run returned `RAILWAY_OK`.

These results do not establish end-to-end memory capture, large payload performance, a
production cutover, or a second deployment from the one-click template. No monitoring or
availability claim is made.

Earlier pack verification from the same date is recorded separately in
[opencode/VERIFICATION.md](../opencode/VERIFICATION.md). Its live T3 pilot and offline
checks are not evidence for this staging stack, and the
[live checklist](../opencode/docs/live-checklist.md) items remain open.
