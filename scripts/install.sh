#!/bin/bash
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd -P)"
dir="$root/plugins/codex-token-pill/skills/token-pill/scripts"
install_codex() {
  local cli='/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex'
  if [[ ! -x "$cli" ]]; then cli="$(command -v codex)"; fi
  if [[ ! -x "$HOME/Applications/Codex X.app/Contents/MacOS/TokenPill" ]]; then
    /bin/bash "$dir/build.sh"
  fi
  "$cli" plugin marketplace add "$root" --json
  "$cli" plugin add codex-token-pill@codex-x-local --json
  "$cli" plugin list -m codex-x-local --json
  /bin/bash "$dir/pill.sh" open
}
install_agy() {
  agy plugin validate "$root" --strict
  agy plugin install "$root"
}
case "${1:-codex}" in
  codex) install_codex ;;
  agy) install_agy ;;
  both) install_codex; install_agy ;;
  *) echo '用法  bash scripts/install.sh [codex|agy|both]' >&2; exit 2 ;;
esac
