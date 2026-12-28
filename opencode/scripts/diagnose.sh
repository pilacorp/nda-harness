#!/usr/bin/env bash
# Diagnose an isolated NDA OpenCode pack install. Never prints secret values.
set -euo pipefail

TARGET_HOME="${HOME}"
PROJECT=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --home) TARGET_HOME="${2:-}"; shift 2 ;;
    --project) PROJECT="${2:-}"; shift 2 ;;
    *) echo "Unknown argument: $1" >&2; exit 2 ;;
  esac
done

status=0
echo "NDA OpenCode pack diagnosis"

if command -v opencode >/dev/null 2>&1; then
  version="$(opencode --version 2>/dev/null || true)"
  echo "OpenCode: ${version:-unknown}"
  if [[ "$version" != *"2."* && "$version" != v2* ]]; then
    echo "OpenCode v2 is required."
    status=1
  fi
else
  echo "OpenCode CLI is missing."
  status=1
fi

key="${OPENVIKING_API_KEY:-}"
if [[ "$key" == ovrk_* ]]; then
  echo "OpenViking credential looks like a ROOT/admin key. Use a per-developer user key."
  exit 1
fi

missing=0
for name in OMNIROUTE_BASE_URL OMNIROUTE_API_KEY OMNIROUTE_MODEL_MAIN OMNIROUTE_MODEL_SMALL OMNIROUTE_MODEL_SPECIALIST; do
  eval "value=\${$name:-}"
  if [[ -z "$value" ]]; then
    echo "Missing $name"
    missing=1
  else
    echo "$name is set"
  fi
done

if [[ -z "${OPENVIKING_URL:-}" ]]; then
  echo "Missing OPENVIKING_URL"
else
  echo "OPENVIKING_URL is set"
fi
if [[ -z "${OPENVIKING_API_KEY:-}" ]]; then
  echo "Missing OPENVIKING_API_KEY"
  echo "OpenViking memory is optional; coding remains usable without it."
  echo "Automatic capture and recall stay inactive until a user key is available."
else
  echo "OPENVIKING_API_KEY is set"
fi

if [[ "$missing" -eq 1 ]]; then
  echo "OmniRoute settings are incomplete. Offline pack checks can continue; live model calls cannot."
fi

CONFIG="$TARGET_HOME/.config/opencode/opencode.json"
if [[ -f "$CONFIG" ]]; then
  echo "Isolated config present: $CONFIG"
  if grep -Eq '"plugin"[[:space:]]*:' "$CONFIG"; then
    echo "Warning: V1 plugin key found. Re-run setup after remove so the pack can migrate it to plugins."
    status=1
  fi
  if grep -q 'superpowers@git+' "$CONFIG"; then
    echo "Warning: Superpowers OpenCode plugin reference found. This pack stages Superpowers skills as files."
  fi
  if grep -q '@openviking/opencode-plugin@2026.12.25' "$CONFIG"; then
    echo "Official OpenViking plugin configured: @openviking/opencode-plugin@2026.12.25"
  else
    echo "Official OpenViking plugin is missing from isolated config."
    status=1
  fi
  if grep -q 'nda-decision' "$CONFIG" || [[ -f "$TARGET_HOME/.config/opencode/nda/plugins/nda-decision/index.mjs" ]]; then
    echo "NDA decision plugin configured: nda-decision"
    if [[ "${NDA_DECISION_ENABLED:-1}" == "0" ]]; then
      echo "NDA decision plugin is disabled by NDA_DECISION_ENABLED=0; workflow stays at documented defaults."
      echo "Numbered-write guard remains active while the plugin is loaded."
    else
      echo "Numbered-write guard is part of nda-decision."
    fi
    if [[ -z "${OMNIROUTE_API_KEY:-}" ]]; then
      echo "Decision classifier credential is missing; coding remains usable and routing falls back to L2 subject to the risk floor."
    fi
  else
    echo "NDA decision plugin is missing from isolated config."
    status=1
  fi
  if grep -q '"openviking"' "$CONFIG" && grep -Eq '"url"[[:space:]]*:[[:space:]]*".*/mcp"' "$CONFIG"; then
    echo "Warning: Direct MCP openviking entry found. The official plugin already registers bundled MCP."
    status=1
  fi
  echo "Plugin capture can upload prompts, assistant turns, tool output, and child sessions after opt-in apply."
else
  echo "No isolated config at $CONFIG"
fi

if command -v opencode >/dev/null 2>&1 && [[ -d "$TARGET_HOME" ]]; then
  export HOME="$TARGET_HOME"
  export XDG_CONFIG_HOME="$TARGET_HOME/.config"
  export XDG_DATA_HOME="$TARGET_HOME/.local/share"
  export XDG_CACHE_HOME="$TARGET_HOME/.cache"
  workdir="${PROJECT:-$TARGET_HOME}"
  if models="$(cd "$workdir" && opencode models --standalone 2>/dev/null)"; then
    echo "Discovered models:"
    echo "$models"
    if echo "$models" | grep -vq '^omniroute/' && echo "$models" | grep -q .; then
      if echo "$models" | grep -q '^opencode/'; then
        echo "Warning: non-OmniRoute models are visible. Direct provider fallback is not fully blocked."
        status=1
      fi
    fi
  else
    echo "Could not list models in the isolated profile."
  fi
fi

echo "Live OmniRoute routing, T3 model picker, and OpenViking ACL checks remain unverified until the live checklist is run."
exit "$status"
