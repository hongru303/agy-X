# Token 透视 2.0 · Codex 与 Antigravity

一份代码提供两个插件入口。输入框底栏显示会话累计、当前轮或上轮 Token 和剩余额度。悬停预览，点击固定。卡片随输入框一起移动，不增加独立浮窗。界面与额度逻辑参考 [agy-X](https://github.com/hongru303/agy-X) 的 `61edba4`，保留 MIT 许可。

## 安装

解压并保留整个目录。打开终端，进入包含本文件的目录，按需选择一条命令。

| 目标 | 命令 |
| --- | --- |
| Codex 桌面版 | `bash scripts/install.sh codex` |
| Antigravity | `bash scripts/install.sh agy` |
| 两端 | `bash scripts/install.sh both` |

### Codex

在 macOS 上使用。需要 Swift 编译器、Node.js 18 或更新版本、支持本地插件的 Codex 和安装在 `/Applications/ChatGPT.app` 的桌面应用。可用 `swiftc --version` 和 `node -v` 检查。安装器就地注册本地插件源，编译并签名生成个人应用目录下的 `Codex X.app`。保留本目录，以便后续通过本地插件源升级。安装器不会覆盖已有同名应用。需要重建时，先把自己安装的旧版 Codex X.app 移至备份目录。

**日常从「Codex X」启动。** 如果 Codex 正在运行，入口可以等你正常退出后再重开一次。用 ⌘Q 退出应用，关掉单个聊天窗口不算退出。菜单栏波形图标可以取消等待，启动后可以隐藏或恢复胶囊。使用原始应用图标启动仍可使用原来的无胶囊界面。

输入框扩展依赖启动时建立的本地 Chromium 进程管道。只有用该入口启动的实例能挂载。插件管理器中的技能提供查询和开关入口。没有修改应用安装包、开放 TCP 调试端口、设置开机自启或使用辅助功能。管道能够访问应用界面，使用前请确认代码来源可信。程序只处理启动器自身启动的 Codex 主页面，在隔离脚本环境里挂载控件。第三方页面不挂载。

### Antigravity

需要 `agy` 命令、Node.js 22 或内置 agy-node，以及 Antigravity 提供的本地调试通道和语言服务环境。终端执行 `agy plugin validate "$PWD" --strict` 可检查插件结构。安装后通过 `agy plugin list` 检查 `agy-x` 的版本，必要时重启 Antigravity。和旧 agy-X 使用同一个插件名，已有自定义版本请先备份。不要同时运行两份底栏脚本。

Antigravity 入口沿用本地 DevToolsActivePort 和语言服务的元数据接口。只向回环地址发起请求，语言服务的鉴权信息由运行环境提供，不需要手填。它不依赖 Codex 启动器。双端版本聚焦用量与额度，未移植旧版的联网汇率、价格估算、历史导出和自动发送命令。

## 交互

- 胶囊和额度图标整体居中，按相邻工具栏的文字高度调节，通常高 20 像素。空间紧张时缩短摘要，避开左右按钮。详情卡宽度最多 460 像素，贴近屏幕边界时自动让位。
- 点击胶囊固定，用箭头翻页，点页码回到最新一轮。点空白、关闭按钮或 Esc 收起。悬停模型名可看分模型统计。Codex 底部的下拉菜单可手动选择同账号最近会话。
- 每组额度用一个图标。上弧为 5 小时，下弧为每周。剩余至少 70% 为绿，30% 至不足 70% 为黄，低于 30% 为红。中心用系统表情分十档，取有效窗口中较低的余量。缺失或过期的窗口不画彩色弧，整组都无数据时隐藏。悬停图标查看余量和重置时间。Codex 显示本地用量快照，Antigravity 分别显示 Gemini 和 Claude。
- 「复制 /compact」只复制命令，操作后由用户决定是否发送。胶囊不读取聊天草稿，不向输入框写入内容。

## 统计与限制

Codex 只读本地 `$CODEX_HOME`（默认为 `~/.codex`）的线程索引、路由和所选会话日志。先识别本地页面会话 ID，缺失时使用桌面路由或最近会话。跨窗口时可在卡片底部核对会话名。记录优先按 `response_id` 去重，按 `turn_id` 分组，累计取 `thread_token_usage`，轮次取 `turn_token_usage`。旧日志只含 `token_count` 时用累计变化去重。继承早期累计的会话只列出本地可见轮次。

输入包含缓存读取，输出包含推理。上下文使用最近快照和实际提供的上限。缺失时不推断。Antigravity 按执行 ID 合并请求，优先采用服务返回的上下文分组，其次在有元数据时估算并标注。两端都不把吞吐量当成账单。桌面更新可能改变 DOM 和日志结构。找不到可用的底栏就不挂载。

## 目录和测试

- `plugins/codex-token-pill/skills/token-pill/ui/` 是唯一的共享控件、样式、数据转换和通信代码。它随 Codex 插件一起安装，根目录的 Antigravity 入口直接引用同一份文件。
- `plugins/codex-token-pill/skills/token-pill/src/` 与 `codex/` 负责本地统计、一次性重开和 Codex 启动管道。
- 根目录的 `plugin.json` 和 `sidecars/token-pill/` 是 Antigravity 入口。安装时请保留完整目录。
- `bash scripts/check.sh` 检查清单、语法、统计和额度转换。可选运行 `node tests/renderer.mjs`，在独立临时配置的 Codex 窗口中对两套底栏样例做交互测试，随后退出该测试实例。

## 移除

先在菜单栏取消尚未执行的自动重开。正常退出从 Codex X 启动的应用后，可删除个人应用目录里的 Codex X.app。各端的卸载命令相互独立。

```bash
cli='/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex'
"$cli" plugin remove codex-token-pill@codex-x-local
"$cli" plugin marketplace remove codex-x-local
```

仅在明确要移除 Antigravity 中的 agy-X 时执行 `agy plugin uninstall agy-x`。
