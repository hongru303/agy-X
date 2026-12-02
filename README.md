# agy-X

一款**零外部依赖、非侵入式**的 Antigravity 会话 Token 透视插件 / Sidecar。  
无需解包或篡改 Antigravity 客户端 ASAR 文件，即可在对话输入框底栏挂载一个实时胶囊按钮（`会话 X.XX · 上轮 X.XX`），让你随时看清**当前会话究竟消耗了多少 Token、上一轮花了多少、用了哪些模型、上下文由什么构成、还剩多少空间、是否需要重开或压缩**。

---

## 目录

- [核心功能与界面说明](#核心功能与界面说明)
- [实现原理与技术架构](#实现原理与技术架构)
- [数据指标与计算口径说明](#数据指标与计算口径说明)
- [环境要求](#环境要求)
- [快速开始（本地试跑）](#快速开始本地试跑)
- [作为 Antigravity 插件安装](#作为-antigravity-插件安装)
- [项目目录结构](#项目目录结构)
- [自定义与二次开发配置](#自定义与二次开发配置)
- [常见问题排查（FAQ）](#常见问题排查faq)
- [License](#license)

---

## 核心功能与界面说明

### 1. 输入框底栏实时胶囊按钮
- 自动挂载到 Antigravity 对话输入框底部工具栏（`.agy-composer-footer` / `[data-testid="input-box-bottom-toolbar"]`），并优先插入在 `#ag-prism-pulse-bar` 等已有状态栏左侧，不遮挡原生发送/模型切换控件。
- 按钮实时显示：`会话 <累计总消耗> · 上轮 <上一轮消耗>`（例如 `会话 16.59M · 上轮 1.01M`）。
- 切换不同对话标签页时自动识别当前 `cascadeId` 并刷新显示；自动监听宿主的 `data-ag-cs-theme` / CSS 类名切换 **Dark / Light** 两套玻璃拟态配色。

### 2. 悬浮预览 + 点击固定双态交互
- **鼠标悬停**：立即弹出「会话 Token 透视」面板，移出胶囊和面板区域后延迟 `240ms` 自动收起（胶囊与面板之间内置透明悬浮桥 `.card::after`，移动鼠标不会误关）。
- **点击胶囊**：将面板**固定（Pinned）**在屏幕上，方便仔细查看数字、切换展开说明或选中复制底部会话 ID；再次点击胶囊或点击页面空白处即可关闭。
- **手动刷新**：右上角提供「刷新」按钮，可绕过前端 `2.5s` 短缓存立即重新拉取最新数据。

### 3. 多模型统计条（Multi-Model Breakdown）
- 标题栏徽标会标明当前主模型及本会话共调用过的模型数（如 `当前: Gemini 4 Hydrogen (High) · 共 2 个模型`）。
- 当同一个会话中途切换过模型时，上方自动展开模型标签条，逐一列出**每个模型的名称、请求次数与各自累计消耗 Token**，并用蓝点高亮当前正在使用的模型。

### 4. 累计总消耗 vs 上一轮消耗（双栏对照）
面板中部并排展示两个核心卡片：

| 指标项 | 左栏：累计总消耗 | 右栏：上一轮消耗 |
| :--- | :--- | :--- |
| **聚合范围** | 当前主会话从创建至今的所有大模型调用 | 通过 `executionId` 聚合的**最近一轮**完整交互（包含该轮内多次工具调用） |
| **大数字** | 主会话全量历史吞吐（含每轮重复缓存读取） | 最近 1 轮对话总吞吐 |
| **请求次数** | 全会话累计调用次数 | 最近 1 轮内触发的模型请求次数 |
| **新增输入** | 累计 `inputTokens`（未命中缓存的新增量） | 本轮累计 `inputTokens` |
| **输出总计** | 累计 `outputTokens` | 本轮累计 `outputTokens` |
| **思考 / 正文** | 拆解 `thinkingOutputTokens` / `responseOutputTokens` | 拆解本轮 `thinkingOutputTokens` / `responseOutputTokens` |
| **缓存读取** | 累计 `cacheReadTokens` | 本轮累计 `cacheReadTokens` |
| **命中率 / 延迟** | 累计缓存命中率 | 本轮缓存命中率 + 最近一次首字延迟（`TTFT`） |

### 5. 上下文构成 & 容量管理
- **容量比例条**：以当前模型的 `maxContextTokens`（如 `512,000`）作为 100% 满条基准，直观展示：`当前已用 / 最大上限 · 已用 X% · 距上限还剩 Y% (Z tok)`。
- **4 维度精准拆解**：
  1. **对话与工具历史**（蓝色）：`TOKEN_TYPE_CHAT_MESSAGES`
  2. **系统指令 & Rules**（紫色）：`TOKEN_TYPE_SYSTEM_PROMPT + TOKEN_TYPE_RULES`
  3. **Skills & Plugins**（青色）：`TOKEN_TYPE_SKILLS + TOKEN_TYPE_PLUGINS`
  4. **工具(N) & 子代理**（橙色）：`TOKEN_TYPE_TOOLS + TOKEN_TYPE_SUBAGENTS + TOKEN_TYPE_MCP_TOOLS`
- **双模式数据源**：优先采用 LanguageServer 返回的官方 `chatStartMetadata.contextWindowMetadata.tokenBreakdown.groups`（底部标注 `官方精准拆解`）；如遇旧记录缺少该字段，则自动回退读取 `promptSections` 与 `tools` JSON 长度按约 `3.8 chars/token` 估算，并按真实上下文上限等比归一化（底部标注 `字符估算拆解`）。

### 6. 上下文健康建议 & 一键 `/compact` 压缩
- **智能健康建议按钮**（点击按钮可展开/收起详细判断说明）：
  - **绿色**（已用 `< 55%`）：`无需重开 · 上下文充裕` — 缓存复用率高，继续当前会话性价比最佳。
  - **黄色**（已用 `55% ~ 78%`）：`可继续 · 建议压缩释放空间` — 暂无需新建会话，建议打包压缩早期历史以腾出余量。
  - **红色**（已用 `>= 78%`）：`建议重开新会话` — 剩余空间较紧张，继续对话容易触发自动截断或注意力下降，建议先压缩或新开会话。
- **一键压缩按钮（`⚡ 压缩上下文 (/compact)`）**：
  - 点击前自动执行两项安全校验：若检测到模型正在输出（取消/停止按钮存在）或输入框有其他草稿文本，会中止触发并给出提示，避免打断生成或覆盖草稿。
  - 校验通过后自动聚焦主输入框、填入 `/compact`、匹配选择斜杠菜单项并触发发送，发送成功后 `900ms` 自动关闭悬浮卡片。

### 7. 完整会话 ID 与复制支持
- 面板底部以等宽字体完整展示当前会话的 UUID（`cascadeId`），已开启 `user-select: text`，支持直接拖选复制用于日志排查或接口调试。

---

## 实现原理与技术架构

`agy-X` 完全在 Antigravity 进程外部通过标准协议挂载 UI 并采集本地指标，**不改动任何客户端源码或 ASAR 资源**：

```text
┌───────────────────────────────────────────────────────────────────────────┐
│ Antigravity 桌面客户端（Renderer 页面进程）                                 │
│                                                                           │
│  [DOM: .agy-composer-footer / input-box-bottom-toolbar]                   │
│     └── <div id="my-token-pill-host">                                     │
│           └── Shadow DOM (open)                                           │
│                 ├── 胶囊按钮 (.btn) + 透视悬浮卡片 (.card)                  │
│                 ├── MutationObserver 自动保活（切换会话/重绘时重新挂载）    │
│                 └── 调用 window.__myTokenPillQuery({ id, cascadeId })     │
└──────────────────────────────┬────────────────────────────────────────────┘
                               │  CDP Runtime.addBinding / Runtime.evaluate
                               ▼
┌───────────────────────────────────────────────────────────────────────────┐
│ 本地守护进程: sidecars/token-pill/token-pill.mjs                           │
│                                                                           │
│  1. 读取 DevToolsActivePort 获取活跃 CDP 调试端口                          │
│  2. GET http://127.0.0.1:<port>/json/list 筛选工作区 page target           │
│  3. 建立 WebSocket 连接并注入 injected-ui.js（含新文档自动注入）            │
│  4. 收到查询绑定调用后，分页请求本地 LanguageServerService：               │
│     POST http://$ANTIGRAVITY_LS_ADDRESS/                                  │
│       exa.language_server_pb.LanguageServerService/                       │
│       GetCascadeTrajectoryGeneratorMetadata                               │
│     Headers: x-codeium-csrf-token: $ANTIGRAVITY_CSRF_TOKEN                │
│  5. 聚合累计/上一轮/多模型/上下文构成，回传给前端 Shadow DOM 渲染            │
└───────────────────────────────────────────────────────────────────────────┘
```

### 关键工程细节

1. **为什么选择 Shadow DOM + 原生 DOM API？**  
   - Antigravity 内置全局 CSS 规则较强，Shadow DOM 可确保胶囊与弹窗的圆角、毛玻璃、字体和颜色变量不会被宿主样式污染。
   - Electron / Antigravity 渲染进程开启了严格的 Trusted Types 安全策略，直接写 `innerHTML` 可能触发 `TrustedHTML` 报错，因此全量 UI 均使用 `document.createElement` 与 `textContent` 构建。
2. **多窗口筛选与过滤**：  
   `isEligiblePageTarget()` 会主动跳过 `devtools://`、`data:`、`about:`、`chrome-extension:`、Launchpad 启动页等无关 target，仅向真正的工作区编辑器窗口注入。
3. **无残留退出清理**：  
   进程收到 `SIGINT`（`Ctrl+C`）或 `SIGTERM` 时，会向所有已连接的页面执行 `window.__myTokenPillCleanup()`，清除定时器、断开 `MutationObserver`、移除事件监听并卸载 DOM 宿主节点后再关闭 WebSocket。

---

## 数据指标与计算口径说明

### 1. 为什么「累计总消耗」常高达几百万甚至上千万 Token？
大语言模型每次请求都是无状态的，每一轮工具调用（读文件、执行命令、查看输出）都会把历史对话重新送给模型，其中绝大多数命中的是 Prompt Cache（缓存读取）：
- **当前上下文占用** = 最近 1 次有效请求的 `inputTokens + cacheReadTokens + cacheWriteTokens`  
  代表**此时此刻**塞进模型上下文窗口里的实际长度（直接受限于 `maxContextTokens`，如 `512k`）。
- **累计总消耗** = 会话启动以来每一次请求的 `(inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens)` 之和  
  代表这个会话从头到尾产生的**累计吞吐总量**。

### 2. 缓存命中率怎么算？
$$\text{cacheHitRate} = \frac{\text{cacheReadTokens}}{\text{inputTokens} + \text{cacheReadTokens} + \text{cacheWriteTokens}}$$

### 3. 主会话 vs 子代理（Subagent）边界
本插件通过页面 DOM 中的 `[data-cascade-id]`（或 URL `/c/<id>`）提取当前主会话的 `cascadeId` 进行查询。  
如果你在会话过程中派发了独立子代理，子代理拥有自己独立的 `cascadeId`，因此子代理自身多轮检索消耗的 Token 不会混入主会话面板中。

---

## 环境要求

1. **Antigravity 已启用本地 CDP 端口**  
   启动 Antigravity 时需携带 `--remote-debugging-port=0`，使客户端在用户目录写入 `DevToolsActivePort` 文件（若你已安装 Obsidian Prism 等启用了 CDP 的插件通常已自动开启）：
   - **macOS**：`~/Library/Application Support/Antigravity/DevToolsActivePort`
   - **Windows**：`%LOCALAPPDATA%\Antigravity\DevToolsActivePort`
   - **Linux**：`${XDG_CONFIG_HOME:-~/.config}/Antigravity/DevToolsActivePort`
2. **LanguageServer 本地环境变量**  
   运行进程需能读取以下两个环境变量：
   - `ANTIGRAVITY_LS_ADDRESS`
   - `ANTIGRAVITY_CSRF_TOKEN`  
   > 在 **Antigravity 集成终端**中启动，或作为 **Antigravity 插件 Sidecar** 托管启动时，这两个环境变量通常已由 Antigravity 自动注入。
3. **Node.js 运行时（零 `npm install`）**  
   - 推荐使用 **Node.js 22+** 或 Antigravity 自带 **`agy-node`**（内置全局 `WebSocket` 与 `fetch`）。
   - 若系统默认 `node` 版本较低（如 Node 18/20，未暴露全局 `WebSocket`），`token-pill.mjs` 启动时会自动查找本地 Antigravity 安装目录中的 `agy-node` 并接管信号重新拉起自身；也支持通过环境变量 `AGY_NODE_BIN` 手动指定可执行文件路径。

---

## 快速开始（本地试跑）

无需修改 Antigravity 配置文件，也不需要安装任何依赖，克隆后即可直接试跑：

```bash
# 1. 克隆仓库
git clone https://github.com/hongru303/agy-X.git
cd agy-X

# 2. 在 Antigravity 内置终端中启动（macOS / Linux 一键脚本）
./scripts/start.sh
```

或者直接通过 `node` / `agy-node` 启动（Windows / macOS / Linux 通用）：

```bash
node sidecars/token-pill/token-pill.mjs
```

启动成功会输出类似日志：

```text
[my-token-pill] Starting local daemon...
[my-token-pill] Attached: your-workspace - Antigravity
```

此时切换回任意对话窗口，输入框底部即可看到胶囊按钮。按 **`Ctrl + C`** 停止脚本，页面上注入的按钮和监听器会自动清理干净。

---

## 作为 Antigravity 插件安装

### 1. 使用 `agy` CLI 校验格式

```bash
# 校验本地克隆目录
agy plugin validate --strict .

# 或直接远程校验 GitHub 仓库
agy plugin validate --strict https://github.com/hongru303/agy-X
```

期望输出：`skills 0 · agents 0 · rules 0 · hooks 0 · mcpServers 0 · sidecars 1` 且 `✔ Validation passed`。

### 2. 安装到本地插件目录

```bash
# 方式 A：通过 CLI 从 GitHub 安装
agy plugin install https://github.com/hongru303/agy-X
```

```bash
# 方式 B：手动复制到 Antigravity 个人插件目录
mkdir -p ~/.gemini/config/plugins
cp -R . ~/.gemini/config/plugins/agy-x
```

---

## 项目目录结构

```text
agy-X/
├── plugin.json                     # Antigravity 插件清单（name / version / repository / logo 等）
├── assets/
│   └── logo.svg                    # 插件图标（轻量 SVG 矢量图）
├── scripts/
│   └── start.sh                    # macOS / Linux 一键启动脚本（自动优先选用 agy-node）
├── sidecars/
│   └── token-pill/
│       ├── sidecar.json            # Sidecar 守护进程声明（command: node）
│       ├── token-pill.mjs          # CDP 目标扫描、WebSocket 桥接、LanguageServer RPC 聚合与兼容自举
│       └── injected-ui.js          # 注入页面的 Shadow DOM 胶囊按钮、悬浮/固定卡片与 /compact 触发器
├── .gitignore
├── LICENSE                         # MIT License
└── README.md
```

---

## 自定义与二次开发配置

所有核心行为均为纯 JS 常量配置，修改后重启脚本即可生效：

| 配置项 | 所在文件 | 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| 窗口扫描间隔 | `sidecars/token-pill/token-pill.mjs` | `POLL_TARGETS_MS = 4000` | 每隔多少毫秒扫描新打开的 Antigravity 窗口 |
| 上下文大小兜底值 | `sidecars/token-pill/token-pill.mjs` | `512000` | 当元数据未返回 `maxContextTokens` 时的回退上限 |
| 字符估算换算比 | `sidecars/token-pill/token-pill.mjs` | `3.8` | 缺少官方拆解时 `promptSections` 的字符转 Token 系数 |
| 前端短缓存时间 | `sidecars/token-pill/injected-ui.js` | `CACHE_TTL_MS = 2500` | 鼠标频繁移入移出时的请求节流时间 |
| 悬浮收起延迟 | `sidecars/token-pill/injected-ui.js` | `240` (ms) | 鼠标移出胶囊及卡片后的自动收起缓冲时间 |
| 健康建议阈值 | `sidecars/token-pill/injected-ui.js` | `55` / `78` (%) | `evaluateContextHealth()` 中黄色压缩提示与红色重开提示百分比 |
| 主题配色变量 | `sidecars/token-pill/injected-ui.js` | `--tp-*` CSS Variables | `:host`（深色）与 `:host([data-light="1"])`（浅色）两套变量 |

---

## 常见问题排查（FAQ）

1. **提示 `DevToolsActivePort not found`**  
   说明 Antigravity 启动时未携带 `--remote-debugging-port=0`。请为 Antigravity 补充该启动参数后重启客户端。
2. **提示 `Missing ANTIGRAVITY_LS_ADDRESS or ANTIGRAVITY_CSRF_TOKEN`**  
   如果在系统独立的 Terminal / iTerm2 中直接启动，默认不会携带 Antigravity 进程的本地 RPC 环境变量。请在 **Antigravity 集成终端**中启动，或通过插件 Sidecar 模式运行。
3. **提示 `Node v18.x does not expose global WebSocket`**  
   脚本未在默认路径探测到 Antigravity 的 `agy-node`。请升级系统 Node 至 22+，或通过环境变量指定：`AGY_NODE_BIN="/path/to/agy-node" node sidecars/token-pill/token-pill.mjs`。
4. **卡片提示「当前位于首页，请进入任意对话后再查看」**  
   首页尚未打开具体会话，DOM 中没有 `data-cascade-id`。点击进入任意对话或发出第一条消息后即可读取。
5. **点击「`⚡ 压缩上下文 (/compact)`」时提示回复未结束或存在草稿**  
   这是内置保护机制：在模型流式输出尚未完成，或输入框已有未发送草稿时，脚本会拒绝强行插入指令以防丢失用户输入。等待回答完成且清空输入框后再点击即可。

---

## License

本项目基于 [MIT License](./LICENSE) 开源。
