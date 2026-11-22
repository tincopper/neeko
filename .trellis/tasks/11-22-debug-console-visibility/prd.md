# Debug Console 必须渲染会话建立前的失败证据

## Goal

构建失败、产物预检阻断、DAP 启动异常等**会话建立前**的失败，已经把原因写进 `consoleLines`，但
DebugPanel 的 Console 页签只在「存在可见会话」时渲染行 —— 失败时恰好没有会话，于是用户被通知指引去
看一个永远空着的面板。

本任务把 Console 的归属判定从「是否有会话」改成「行属于当前项目」，并让失败路径统一走
`error` 横幅 + 自动聚焦 Console，使**任何失败原因都至少有一个可见落点**。

## 现状事实（可指到文件）

| # | 事实 | 位置 |
| --- | --- | --- |
| 1 | Console 页签仅在 `session` 非空时渲染 `DebugConsolePane`，否则显示 "Debug output appears here after starting a session for this project" | `components/DebugPanel.tsx`（console 分支；门控由 `8667e17b` 引入） |
| 2 | `consoleLines` 的**唯一**消费者就是 `DebugConsolePane` | `rg consoleLines src` |
| 3 | Go/Rust 构建失败：`pushBuildLogTail(stdout, stderr)` 推 stderr 尾部 50 行 + `notifyDebugError` 弹通知 | `exec/nativeDebug.ts:87/93/103`、`exec/debugConsole.ts:18` |
| 4 | 构建失败路径**不写** `error` / `errorProjectId` / `panelOpen` —— 面板内无横幅、无归属 | 同上 |
| 5 | Java 前置阻断（产物预检、模块根守卫、选择器、launcher、bundle）同样只 `pushConsole` + 通知 | `languages/java/debug.ts:209/229/240/288/313`、`store/javaDebugStore.ts:187` |
| 6 | 会话启动失败路径**已经**写 `{error, errorProjectId, panelOpen, panelTab:'console'}` | `store/debug/sessionSlice.ts:58/165` |
| 7 | 入口已 `openPanel('console')`（面板会打开、页签也选中），所以用户确实看到了那个空提示 | `exec/launch.ts:124`、`javaDebugStore.ts:178` |
| 8 | 会话可见性已有唯一判定 `isSessionVisibleFor`（修 #14 的产物） | `runner/sessionVisibility.ts` |
| 9 | 现有组件测试只覆盖 `DebugBreakpointsPane` / `DebugRunDropdown` / `DebugToolbar`，Console 门控无测试 | `components/__tests__/` |

## 复现步骤

1. 在 `go-demo`（`/Users/tomgs/workspaces/go_space/go-demo`）对 `interview/interview_test.go` 任一用例点 Debug；
2. 前置构建 `go test -c -o … -gcflags 'all=-N -l' ./interview` 因 `go vet` 失败（`interview_test.go:131:14: conversion from int to string …`）返回 exit=1；
3. 结果：通知 "Build failed; debug not started (see the build log in the DebugPanel console)"；DebugPanel 已打开、Console 页签已选中，但内容区是空提示 —— **没有任何一行构建错误**。

## Requirements

### R1 · Console 归属按项目（每行携带），换项目不丢历史

- 每个 console 行在**写入时**带上所属项目，读取时按当前项目过滤 —— 归属不再依赖「当前是否有会话」；
- **换项目不清空任何行**：切到 B 再看回 A，A 的历史证据仍在（用户可能正拿它对照修代码）；
- 归属由**唯一的写入渠道**盖戳（`pushConsole` 是全部 37 处写入点的唯一入口），不在每个调用点手传；
- Console 页签的可见性判定抽成与 `isSessionVisibleFor` 同级的**唯一纯函数**，禁止在组件里另写一份；
- 行缓冲按项目分别限长（每项目 ≤200 行），避免长期使用后无界增长。

### R2 · 会话建立前的失败必须有面板内落点

统一失败出口，一条调用同时完成三件事：

1. 认领写入归属到该项目（供后续 `pushConsole` 盖戳）；
2. 把失败详情（编译器/构建器原文尾部 ≤50 行）推入 console；
3. 置 `error` + `errorProjectId` + `panelOpen: true` + `panelTab: 'console'`，再发同一文案的通知。

覆盖 Go/Rust 构建失败与产物解析失败、Java 前置阻断（产物预检 / 模块根 / 选择器 / launcher / bundle）。

### R3 · 空态语义正确

- 有行且属于当前项目 → 渲染行（无会话也一样）；
- 当前项目无行 → 提示必须说明"本项目还没有输出"，不得冒充"失败原因不存在"；
- 其它项目的行不渲染、不泄漏（显示空态，但**不得删除**它们 —— 切回原项目要还能看到）。

### R4 · 不改变既有成功路径

- 成功会话的 Console 行为不变（启动后照常 `panelTab: 'session'`）；
- 会话启动失败路径（已写 `error`）行为不变，只是 console 现在也能显示；
- 不改 DAP 协议、适配器选择、会话生命周期。

## Acceptance Criteria

- [ ] **A1 Go 构建失败可见**：复现步骤中，Console 页签出现 `interview_test.go:131:14: conversion from int to string …` 原文，同时通知与面板横幅给出同一句摘要。
- [ ] **A2 Rust 同源验证**：`cargo build` 失败（构造一处编译错误）时，Console 出现 cargo 错误原文。
- [ ] **A3 Java 前置阻断可见**：产物不可信被阻断时，Console 出现阻断消息（不只通知）。
- [x] **A4 历史保留 + 不串台**：项目 A 失败 → 切到项目 B（空态，不显示 A 的行）→ 切回项目 A，**仍能看到 A 的失败原文**（有单测）。
- [x] **A5 空态不撒谎**：当前项目无任何行时提示为「本项目还没有输出」，且不出现"看起来成功"的假象。
- [x] **A6 成功路径不变**：成功启动会话后 Console 与会话页签行为与今天一致（现有用例全绿 + 新增断言）。
- [x] **A7 单一判定**：Console 可见性判定只有一处实现，组件只调用它。
- [x] **A8 门禁**：`pnpm lint:fe`、`pnpm test:fe` 全绿（本任务不触碰 Rust）。

## Non-goals

- 不做「构建失败弹模态框」；
- 不把 console 行做成可下载日志文件；
- 不统一 Go/Rust/Java 的运行前置逻辑（那是兄弟任务 `java-artifact-guard` 与后续任务的事）；
- 不改通知中心的去重/折叠策略。

## Notes

- 判断「该不该可见」的**主语是行**，不是会话：行的归属在写入时确定，读时按当前项目过滤 —— 与
  `errorProjectId` 完全同构，直接沿用该惯用法即可，不要发明第二套。
- **历史是可用的证据**：一次失败往往要对照着修代码，切项目就清掉等于让用户重新制造失败。因此归属
  必须是「每行携带」而非「全局唯一缓冲」—— 后者只能靠清空来保证不串台。
- 该缺陷对用户的实际伤害是「通知指向一个空白」，比没有通知更糟：它会让人以为问题已被记录。
