"""Installed pre-commit entrypoint. Standard library only.

The harness no longer stores or runs a configured unit-test command, so this
script never reads ``config.json``, ``profile.json`` or any command. The
repository's own pre-commit hook is the only test gate.
"""
import sys


def main():
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
