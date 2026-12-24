# 注释翻译失败诊断详情

> 子任务：父任务 `12-23-comment-translation-ux`。依赖子任务 `12-23-01-comment-translation-progressive` 的增量结果/失败事件。

## Goal

让注释翻译失败可排查：保留失败段原文、失败类型与原因、原始模型响应摘要、尝试次数及运行上下文；在编辑器头部提供可查看/复制的失败详情，并输出结构化控制台日志。

## Requirements

- R3.1 引擎为每个失败段保留结构化诊断：address、失败段原文（source）、`validation` / `transport` 类型、原因、原始模型响应摘要（截断并标注）、尝试次数（strict 重试后为 2）；`transport` 保留错误消息/可选 stack。
- R3.2 控制器结果补充 `failures: CommentFailureDetail[]`（含 `groupKey`、组行范围 `fromLine/toLine`），并继续透传 `failureReasons` / `failureKinds` / `failedAddresses` 兼容现有 UI/测试。
- R3.3 编辑器头部在存在失败且空闲时提供可发现的详情入口；打开对话框展示文件、目标语言、agent/model、profile 上下文与逐条失败详情（原文、类型、原因、原始响应摘要、尝试次数），支持复制全部/单条诊断。
- R3.4 每次翻译结束（含部分失败）向控制台输出结构化诊断日志（含上下文与失败列表）；无失败时不输出失败日志。
- R3.5 现有失败行为不回退：validation chip 点击只重试该组；transport 失败继续经通知中心汇总；类型判定仍来自引擎标注，不从 reason 文本反推。

## Acceptance Criteria

- [x] validation 失败详情包含失败段原文、reason、截断后的 rawResponse、attempts；strict 重试成功后该段不出现在 failures；重试仍失败 attempts=2。
- [x] transport 失败详情包含错误消息与 kind=transport；原有通知中心行为保持。
- [x] 控制器 `failures` 带 groupKey 与行范围；现有 `failureReasons` / `failureKinds` 字段仍正确。
- [x] 头部失败入口仅在 `failed > 0` 且非运行中显示；打开对话框可看到全部字段；复制按钮把格式化诊断写入剪贴板并反馈成功/失败；关闭正常。
- [x] 有失败时控制台输出包含 filePath/targetLanguage/agentId/modelId/profile/failures 的结构化日志；无失败不输出。
- [x] 既有 `commentTranslationFailures`、失败 chip 单组重试、`entryWiring` 测试不回归；新增测试全绿。

## Dependencies / Out of Scope

- 前置：`12-23-01-comment-translation-progressive`（增量 outcome/结果结构）。
- 不持久化失败详情到磁盘/数据库；不新增 Rust 命令；不改通知中心数据结构（复用现有 `addNotification`）。
- 不实现选区入口（子任务 4）与恢复（子任务 2）。
