# 运行/调试失败必须可见，且不得执行不可信产物

## Goal

本任务是**验收与需求汇总层**，自身不实现代码。它把两个同源缺陷收敛到一条用户可感知的约定上：

> 点 Run/Debug 时，**该跑的必须是当前源码对应的产物**；跑不起来时，**必须看得到为什么**。

两个缺陷都不是 DAP 协议层问题，而是「运行前置」与「失败证据」两条链各自的缺口：

| # | 缺陷 | 用户看到的现象 | 实际发生 |
| --- | --- | --- | --- |
| D1 | Java 把 `target/` 当可信输入 | `java.lang.Error: Unresolved compilation problem: List cannot be resolved to a type`（栈指向自己写的行，像运行期 bug） | 执行了更早一次 ECJ 编译失败留下的**错误桩 class**；源码其实是好的 |
| D2 | 失败证据写进 console，但 console 在无会话时不渲染 | Go Debug 只弹 "Build failed; debug not started (see the build log in the DebugPanel console)"，**打开 Console 页签是空的** | `pushBuildLogTail` 把 stderr 尾部写进 `consoleLines`，但 `DebugPanel` 只在 `session` 存在时渲染 `DebugConsolePane`；构建失败恰无会话 |

## 事故证据（原始输入）

- **D1**：`learning-algorithm` 工程，源码 mtime 21:17:16（已含 import）→ 21:17:27 运行失败 → JDTLS 21:17:43 才产出正确 class；失败时执行的 class 的 `test1()` 反编译为 `throw new Error("Unresolved compilation problem: …")`。
- **D2**：`go-demo` 工程，Debug 单测报构建失败；实跑同一条前置命令 `go test -c -o … ./interview` 得到 `interview/interview_test.go:131:14: conversion from int to string …`（vet 拦截），加 `-vet=off` 即可产出二进制 —— 证明**构建确实失败且原因存在**，只是没被呈现。

## 任务映射

| 子任务 | 归属 | 状态 |
| --- | --- | --- |
| [`11-22-java-artifact-guard`](../11-22-java-artifact-guard/prd.md) | D1：Java 产物可信性三判据（存在 / 新鲜 / 非桩）+ Run·Debug 单一闸门 | planning |
| [`11-22-debug-console-visibility`](../11-22-debug-console-visibility/prd.md) | D2：console 归属按项目而非会话 + 失败路径自动聚焦 | planning |

**排序不是依赖**：两个子任务改动面不相交（Java 语言模块 / DebugPanel 渲染与 store 归属），可并行实现；任一先合入都不影响另一个的正确性。

## 跨子任务验收标准

- [ ] **X1 同一条工程链路可自证**：以 `go-demo` 为例，构建失败时用户**不离开 DebugPanel** 就能读到 `interview/interview_test.go:131:14 …` 这行原文。
- [ ] **X2 同一条工程链路可自证（Java）**：以 `learning-algorithm` 为例，产物不可信时不再出现 `Unresolved compilation problem`，而是要么自动编译后通过，要么阻断并给出 javac 原文。
- [ ] **X3 无静默失败**：`rg "pushConsole\('err'"` 命中的每一条前置/失败路径，在无会话状态下都能在 Console 页签被读到（新增路径必须沿用同一归属机制）。
- [ ] **X4 跨项目隔离不回归**：项目 A 的失败证据在项目 B 的 DebugPanel 中不可见（8667e17b 的初衷必须保住）。
- [ ] **X5 无「看起来成功」的空面板**：失败且无内容可展示时，Console 页签必须给出明确原因，而不是 "Debug output appears here after starting a session"。
- [ ] **X6 门禁全绿**：两个子任务各自的 `pnpm lint:fe` / `pnpm test:fe` / `pnpm lint:rust` / `pnpm test:rust` 通过。

## Non-goals

- 不重构 DAP 协议层、会话生命周期、适配器后端选择；
- 不把「构建失败」升级成阻塞式弹窗（证据在面板内可见即可，通知保持轻量）；
- 不引入跨语言统一的「运行前置框架」——两个子任务各自在同层收敛（Java 语言模块 / Debug 面板），不做过早抽象。

## Notes

- 两个缺陷的共同点：**「谁负责保证前提成立」没有主人**。D1 里产物由语言服务器异步产生却无人校验；D2 里证据被写入却无人渲染。
- 判定优先级：先让失败可见（D2，成本最低、影响面最广），再让产物可信（D1，改动更深）。若只想先解一个，选 D2。
