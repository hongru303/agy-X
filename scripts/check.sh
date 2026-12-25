#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
src=plugins/codex-token-pill/skills/token-pill/src
/usr/bin/swiftc -swift-version 5 -module-cache-path "${SWIFT_MODULE_CACHE_PATH:-$tmp/cache}" "$src"/{Usage,Pricing,Store}.swift tests/Checks.swift -o "$tmp/Checks"
"$tmp/Checks"
for file in scripts/*.sh plugins/codex-token-pill/skills/token-pill/scripts/*.sh; do /bin/bash -n "$file"; done
/usr/bin/ruby -ryaml -rjson -e '
dir="plugins/codex-token-pill"
plugin=JSON.parse(File.read(dir+"/plugin.json"))
compat=JSON.parse(File.read(dir+"/.codex-plugin/plugin.json"))
market=JSON.parse(File.read(".agents/plugins/marketplace.json"))
ui=plugin["extensions"]["com.openai"]["interface"]
raise unless ui==compat["interface"] && ui["shortDescription"].length<=30
raise unless plugin["name"]==compat["name"] && plugin["version"]==compat["version"] && market["plugins"][0]["name"]==plugin["name"]
skill=YAML.safe_load(File.read(dir+"/skills/token-pill/SKILL.md").split("---")[1])
raise unless skill["name"]=="token-pill" && skill["description"].is_a?(String)
puts "Manifests and skill OK"
'
for file in plugins/codex-token-pill/skills/token-pill/{codex,ui}/*.mjs plugins/codex-token-pill/skills/token-pill/ui/pill.js sidecars/token-pill/*.mjs tests/*.mjs; do node --check "$file"; done
node --test tests/usage.test.mjs
if command -v agy >/dev/null; then agy plugin validate "$PWD" --strict; fi
