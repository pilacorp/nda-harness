#!/usr/bin/env bash
# Preview or stage the NDA OpenCode pack into an isolated home.
set -euo pipefail

PACK_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APPLY=0
TARGET_HOME=""
PROJECT=""

usage() {
  cat <<'EOF'
Usage: setup.sh [--preview] [--apply] --home DIR [--project DIR]

Default is preview. --apply writes only to an isolated --home, never the active profile.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --preview) APPLY=0; shift ;;
    --apply) APPLY=1; shift ;;
    --home) TARGET_HOME="${2:-}"; shift 2 ;;
    --project) PROJECT="${2:-}"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; usage; exit 2 ;;
  esac
done

if [[ -z "$TARGET_HOME" ]]; then
  echo "setup requires --home DIR for an isolated profile" >&2
  exit 2
fi

REAL_HOME="$(python3 -c 'import pwd,os; print(pwd.getpwuid(os.getuid()).pw_dir)')"
TARGET_HOME="$(python3 -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "$TARGET_HOME")"
REAL_HOME="$(python3 -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "$REAL_HOME")"

if [[ "$TARGET_HOME" == "$REAL_HOME" ]]; then
  echo "Refusing to edit the active profile at $REAL_HOME. Pass an isolated --home." >&2
  exit 2
fi

if [[ "$APPLY" -eq 0 ]]; then
  echo "Preview only. No files will be written."
  echo "Would stage pack into isolated home: $TARGET_HOME"
  echo "Would merge $PACK_ROOT/templates/opencode.jsonc into $TARGET_HOME/.config/opencode/opencode.json"
  echo "Would register official plugin @openviking/opencode-plugin@2026.12.25 and its bundled MCP."
  echo "Would stage local nda-decision plugin for workflow routing and numbered-write protection."
  echo "Would copy agents, commands, and skills. Direct MCP is not staged."
  echo "OpenViking capture stays off until --apply. Credentials stay outside Git."
  if [[ -n "$PROJECT" ]]; then
    echo "Would copy project overlay into $PROJECT/.opencode"
  fi
  exit 0
fi

exec python3 "$(dirname "$0")/stage.py" setup "$TARGET_HOME" "$PROJECT"
