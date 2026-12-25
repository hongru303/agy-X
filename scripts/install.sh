#!/bin/bash
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd -P)"
dir="$root/plugins/codex-token-pill/skills/token-pill/scripts"
install_codex() {
  local cli='/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex'
  if [[ ! -x "$cli" ]]; then cli="$(command -v codex)"; fi
  local app="$HOME/Applications/Codex X.app" info version stage upgraded=no
  if [[ ! -e "$app" ]]; then
    /bin/bash "$dir/build.sh"
  else
    info="$app/Contents/Info.plist"
    if [[ -L "$app" || "$(/usr/bin/plutil -extract CFBundleIdentifier raw "$info")" != local.codexx.Inline ]]; then
      echo "同名应用不属于此插件，未覆盖 $app" >&2
      return 1
    fi
    /usr/bin/codesign --verify --strict "$app"
    version="$(/usr/bin/plutil -extract CFBundleShortVersionString raw "$info")"
    if [[ "$version" == 2.0.0 ]]; then
      stage="$(mktemp -d "$HOME/Applications/.codex-x.XXXXXX")"
      /bin/bash "$dir/build.sh" "$stage"
      mv "$app" "$stage/Codex X-2.0.0.backup"
      if ! mv "$stage/Codex X.app" "$app"; then
        mv "$stage/Codex X-2.0.0.backup" "$app"
        return 1
      fi
      echo "旧启动器已备份到 $stage/Codex X-2.0.0.backup"
      upgraded=yes
    elif [[ "$version" != 2.1.0 ]]; then
      echo "未覆盖已有的 Codex X $version，请先确认版本并备份。" >&2
      return 1
    fi
  fi
  "$cli" plugin marketplace add "$root" --json
  "$cli" plugin add codex-token-pill@codex-x-local --json
  "$cli" plugin list -m codex-x-local --json
  if [[ "$upgraded" == yes ]]; then
    echo '升级完成。请在正常退出 Codex 后从「Codex X」启动。'
  else
    /bin/bash "$dir/pill.sh" open
  fi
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
