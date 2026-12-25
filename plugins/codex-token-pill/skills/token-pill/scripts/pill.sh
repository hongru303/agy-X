#!/bin/bash
set -euo pipefail
dir="$(cd "$(dirname "$0")" && pwd -P)"
app="$HOME/Applications/Codex X.app"
exe="$app/Contents/MacOS/TokenPill"
if [[ ! -x "$exe" ]]; then
  case "${1:-open}" in stop|cancel) exit 0 ;; esac
  /bin/bash "$dir/build.sh"
fi
case "${1:-open}" in
  open)
    /usr/bin/open "$app"
    "$exe" --control show ;;
  wait) /usr/bin/open -g "$app" --args --when-quit ;;
  stats)
    if [[ -z "${CODEX_THREAD_ID:-}" ]]; then
      echo '工具环境未提供会话 ID，未猜测其他对话的用量。' >&2
      exit 1
    fi
    exec "$exe" --json --thread "$CODEX_THREAD_ID" ;;
  stop) exec "$exe" --control hide ;;
  cancel) exec "$exe" --control cancel ;;
  *) echo '用法  pill.sh [open|wait|stats|stop|cancel]' >&2; exit 2 ;;
esac
