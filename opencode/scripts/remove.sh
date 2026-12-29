#!/usr/bin/env bash
# Remove pack files from an isolated home. Preview by default.
set -euo pipefail

APPLY=0
TARGET_HOME=""
PROJECT=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --preview) APPLY=0; shift ;;
    --apply) APPLY=1; shift ;;
    --home) TARGET_HOME="${2:-}"; shift 2 ;;
    --project) PROJECT="${2:-}"; shift 2 ;;
    *) echo "Unknown argument: $1" >&2; exit 2 ;;
  esac
done

if [[ -z "$TARGET_HOME" ]]; then
  echo "remove requires --home DIR" >&2
  exit 2
fi

REAL_HOME="$(python3 -c 'import pwd,os; print(pwd.getpwuid(os.getuid()).pw_dir)')"
TARGET_HOME="$(python3 -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "$TARGET_HOME")"
REAL_HOME="$(python3 -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "$REAL_HOME")"
if [[ "$TARGET_HOME" == "$REAL_HOME" ]]; then
  echo "Refusing to edit the active profile at $REAL_HOME." >&2
  exit 2
fi

if [[ "$APPLY" -eq 0 ]]; then
  echo "Preview only. Would remove pack files from $TARGET_HOME"
  exit 0
fi

exec python3 "$(dirname "$0")/stage.py" remove "$TARGET_HOME" "$PROJECT"
