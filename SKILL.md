---
name: agy-x
description: "安装、启动或排查 agy-X 与 Codex X 的输入框底栏 Token 透视插件。支持会话和逐轮用量、缓存、上下文、剩余额度和双弧图标。Codex 还支持标准价费用估算。"
---

# agy-X 与 Codex X

从当前版本的完整项目目录运行命令，保留两个入口共用的 ui 文件。只安装用户指定的一端，用户明确需要双端时才同时安装。

- 安装 Antigravity 入口用 `bash scripts/install.sh agy`。通过 `agy plugin list` 核对版本。临时运行可在 Antigravity 内置终端执行 `bash scripts/start.sh`。已启用插件时不要再启动第二份脚本。
- 安装 macOS Codex 入口用 `bash scripts/install.sh codex`。嵌入功能从个人应用目录的 Codex X 启动。用户同意下次正常退出后重开时可使用一次性等待功能，不要强制关闭正在执行任务的 Codex。
- 同时安装两端用 `bash scripts/install.sh both`。查询 Codex 当前会话统计的说明见 `plugins/codex-token-pill/skills/token-pill/SKILL.md`。
- 排查时先检查客户端版本、本地运行依赖、插件是否启用，以及是否已进入本地对话。不要输出环境中的鉴权信息、聊天正文或其他会话的数据。

悬停查看详情，点击固定，点页码回到最新轮次。额度图标只根据有效窗口展示数据。复制压缩命令不会发送消息。口径、依赖和移除方法见 README.md。
