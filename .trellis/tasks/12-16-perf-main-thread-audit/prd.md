# 前端性能审计：主线程阻塞与 CPU 热点

## Goal

承接用户反馈「`tauri://localhost`（WKWebView WebContent 进程）CPU 占用很高」的 Web Inspector Timeline 证据，
对前端 + IPC 层做一次静态审计，产出**主线程阻塞动作**与**性能风险点**清单（含证据/文件行号/验证方法/修复方向）。
本任务**只产出分析与优先级建议，不做实现改动**。

## 背景（来自 15s Timeline 观测）

- CPU 基线全程存在（~20–30%），11.3–11.6s 出现 218.5% 尖峰（浅绿 = JS 为主）。
- Network：`wait_live_sessions` 25s 挂起；两个会话的 `terminal_drain_wait` 每 500–640ms 回一次小包；
  **每次有数据后紧跟一个 `terminal_drain` 返回 0B**，且耗时与同会话 long-poll 相同（620ms/485ms）。
- Layout & Rendering / JavaScript & Events 的突发节奏与 drain 回包严格对齐。
- Memory 峰值 941.77 MB（10.2s 爬升 → 11.3s 达峰 → 11.6s 回落，与尖峰同时）。

## Requirements

- R1 产出审计报告：`.trellis/tasks/12-16-perf-main-thread-audit/analysis.md`
- R2 每条发现必须给出：位置（file:line）、触发条件、阻塞/耗 CPU 的机理、证据强度（实测 / 静态推断）、
  验证方法（Web Inspector 或 `sample` 具体动作）、修复方向与预估收益。
- R3 覆盖范围：
  - 前端 JS 主线程：同步重活（大 JSON 解析/序列化、大字符串/正则、深拷贝、循环内 DOM 读写/强制回流、
    同步存储访问）、长列表/大树重渲染、事件与定时器风暴、动画的非合成属性
  - 渲染层：无限 CSS 动画、Canvas/WebGL 终端渲染器、GPU 加速默认值
  - IPC 层：同步 `#[tauri::command]`（主线程执行）、长轮询并发占位与排队、单次响应 >2MB（红线 4）
  - 终端流水线：每 chunk 的额外 IPC、后台/隐藏会话常驻 drain、chunk 大小与合并
- R4 输出按「实测已确认 / 高度可疑 / 待验证」分级，并给出可立即验证的 3 步以内确认清单。
- R5 不做任何代码改动；不改 spec（除非发现需要沉淀的判据，另开任务或在本任务收尾时评估）。

## Out of Scope

- 实现修复（后续另立任务）
- Rust 侧与前端无关的 CPU 消耗（fseventsd / LSP server 进程等，仅在与 WebContent 进程交互时提及）

## Acceptance Criteria

- [x] `analysis.md` 存在且覆盖 R3 四类范围
- [x] 每条发现均含 file:line + 机理 + 证据强度 + 验证方法 + 修复方向
- [x] 有按性价比排序的 Top 修复清单
- [x] 无代码改动（`git status` 干净，除 `.trellis/` 下文档）
