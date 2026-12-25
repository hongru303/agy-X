---
name: token-pill
description: "当用户要打开或隐藏 Codex X 输入框底栏胶囊，或查询当前会话用量、逐轮消耗、预估费用、缓存、上下文和剩余额度时使用。支持 macOS 本地 Codex。"
---

只执行用户要求的操作。以本技能目录为工作目录运行脚本。不要关闭 Codex，不修改安装包、聊天内容或输入框。

- 显示胶囊用 `bash scripts/pill.sh open`。如果已从原应用启动 Codex，启动器会询问是否等正常退出后重开一次。用户已明确要求正常退出后自动重开一次时用 `bash scripts/pill.sh wait`。取消这一次重开用 `bash scripts/pill.sh cancel`。该设置不跨重启。
- 隐藏胶囊用 `bash scripts/pill.sh stop`。这会暂停当前嵌入界面，不会退出 Codex。
- 查当前会话用量用 `bash scripts/pill.sh stats`，通过 CODEX_THREAD_ID 定位。不要从别的会话猜测。脚本读取本机记录，未提供或已过重置时间的额度均标为未知。

会话累计取 total.total，每轮用量取 turns 中的 usage.total。输入已包含缓存，推理已包含在输出中。上下文占比取 last.total 除以 limit。partial 为真时累计包含较早用量，本地轮次不完整。额度取 quotas 中各周期的 100 减 usedPercent，reset 为 Unix 秒。以上为用量快照，不能据此判断实际账单。

会话、轮次和模型的 cost.usd 是按 OpenAI Codex 标准速度美元单价得出的参考费用。models 中的 rate 按百万 Token 列出新增输入、缓存读取、输出单价，rateDate 为核对日期。缺少 cost.usd 时说未计价。cost.pricedTokens 与对应 Token 总数不一致或 cost.unpricedCalls 大于零时，只能报告部分估算。请区分预估费用和订阅实际扣款。

胶囊仅进入本地会话后可见。悬停看详情，点击固定，点额度图标看短周期和每周余量。菜单栏波形图标可暂停或取消自动重开。
