#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd -- "$SCRIPT_DIR/.." && pwd)"
ENTRY="$ROOT_DIR/sidecars/token-pill/token-pill.mjs"

resolve_node() {
  if [[ -n "${AGY_NODE_BIN:-}" && -x "${AGY_NODE_BIN}" ]]; then
    echo "$AGY_NODE_BIN"
    return 0
  fi

  local candidates=(
    "$HOME/Library/Application Support/Antigravity/bin/agy-node"
    "/Applications/Antigravity.app/Contents/Resources/app/bin/agy-node"
    "$HOME/.local/share/antigravity/bin/agy-node"
    "$HOME/.antigravity/bin/agy-node"
  )
  for bin in "${candidates[@]}"; do
    if [[ -x "$bin" ]]; then
      echo "$bin"
      return 0
    fi
  done

  if command -v node >/dev/null 2>&1; then
    echo "$(command -v node)"
    return 0
  fi

  return 1
}

NODE_BIN="$(resolve_node || true)"
if [[ -z "$NODE_BIN" ]]; then
  echo "[my-token-pill] Error: Neither Antigravity agy-node nor node was found." >&2
  exit 1
fi

exec "$NODE_BIN" "$ENTRY" "$@"
