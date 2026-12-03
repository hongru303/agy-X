---
name: agy-x
description: >-
  Install, enable, run, or update the agy-X Antigravity Token Insight plugin
  (bottom-bar session/last-turn token pill, context capacity breakdown, and one-click /compact).
  Use this skill whenever the user wants to install agy-X, add the token usage pill to Antigravity,
  run it temporarily, or troubleshoot agy-X installation.
---

# agy-X 安装与使用助手

`agy-X` 是一个零外部依赖的 Antigravity 插件，用于在聊天输入框底部渲染 `会话 xx · 上轮 xx` 胶囊按钮，悬停或点击即可查看累计消耗、上一轮消耗、模型分布、上下文构成与容量占比，并支持一键触发 `/compact` 压缩上下文。

## 安装流程

当用户要求安装或启用 `agy-X` 时，按以下步骤执行：

### 1. 定位插件源码目录

1. 首先检查**本 `SKILL.md` 所在目录**（即 `<skill_dir>`）是否同时包含 `plugin.json` 与 `sidecars/token-pill/token-pill.mjs`。
   - 如果是（通过 Skill Hub 关联代码仓库安装时通常会包含完整仓库），直接将该 `<skill_dir>` 作为源码目录 `SRC_DIR`。
2. 如果当前 Skill 目录只包含 `SKILL.md` 而缺少 `plugin.json` / `sidecars/`，将远程仓库克隆到临时目录：
   ```bash
   rm -rf /tmp/agy-x
   git clone https://github.com/hongru303/agy-X.git /tmp/agy-x \
     || git clone git@github.com:hongru303/agy-X.git /tmp/agy-x
   ```
   此时 `SRC_DIR=/tmp/agy-x`。

### 2. 安装到本地 Antigravity 插件目录

将插件安装到 `~/.gemini/config/plugins/agy-x`（或优先使用 `agy plugin install`）：

```bash
TARGET_DIR="$HOME/.gemini/config/plugins/agy-x"
mkdir -p "$HOME/.gemini/config/plugins"

# 方式 A：如果 agy CLI 支持本地安装，优先尝试
if command -v agy >/dev/null 2>&1; then
  agy plugin install "$SRC_DIR" || true
fi

# 方式 B：确保完整复制插件文件到全局插件目录（排除 .git）
if [[ ! -f "$TARGET_DIR/plugin.json" || "$SRC_DIR" != "$TARGET_DIR" ]]; then
  rm -rf "$TARGET_DIR"
  mkdir -p "$TARGET_DIR"
  tar -C "$SRC_DIR" --exclude='.git' -cf - . | tar -C "$TARGET_DIR" -xf -
fi

chmod +x "$TARGET_DIR/scripts/start.sh"
```

> 说明：如本机 `~/.gemini/config/plugins/agy-x` 已存在旧版本，上述步骤会替换为最新版本。如使用临时克隆目录 `/tmp/agy-x`，完成后可清理 `rm -rf /tmp/agy-x`。

### 3. 检查运行前提并验证安装

1. **确认核心文件完整**：
   检查 `~/.gemini/config/plugins/agy-x/plugin.json`、`sidecars/token-pill/sidecar.json`、`sidecars/token-pill/token-pill.mjs`、`sidecars/token-pill/injected-ui.js` 均已就位，并对 JS 文件做语法检查（若有 `node` 或 `agy-node`）：
   ```bash
   ls -la "$HOME/.gemini/config/plugins/agy-x/sidecars/token-pill"
   ```
2. **检查远程调试端口（CDP）是否开启**：
   - macOS：`~/Library/Application Support/Antigravity/DevToolsActivePort`
   - Linux：`${XDG_CONFIG_HOME:-$HOME/.config}/Antigravity/DevToolsActivePort`
   - Windows：`%LOCALAPPDATA%\Antigravity\DevToolsActivePort`
   如果文件不存在，提示用户在启动 Antigravity 时加上 `--remote-debugging-port=0`。
3. **引导启用 / 生效**：
   - 安装完成后，在回复中提供链接 `[agy-X](customization://agy-x)` 方便用户直接在 Antigravity 插件管理页查看或开启；如插件未立即挂载，提示用户重启 Antigravity 或在自定义页面切换一次启用状态即可生效。
   - 如果用户只是想**立即临时试跑**而不想等重启，可指导或运行：
     ```bash
     bash "$HOME/.gemini/config/plugins/agy-x/scripts/start.sh"
     ```
     看到 `[agy-X] Attached: ...` 即表示挂载成功。

## 常见排查

- **`DevToolsActivePort not found`**：Antigravity 启动时未开启 `--remote-debugging-port=0`。
- **`Missing ANTIGRAVITY_LS_ADDRESS or ANTIGRAVITY_CSRF_TOKEN`**：如果手动终端试跑，需要在 **Antigravity 软件自带的集成终端** 内执行启动命令。
- **更新插件**：重新拉取仓库或更新 Skill 后，再次执行第 2 步覆盖 `~/.gemini/config/plugins/agy-x` 并重新启用 `[agy-X](customization://agy-x)`。
