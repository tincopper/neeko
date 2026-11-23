# 实施计划：Console 归属按项目 + 失败证据必有落点

> 依据 `prd.md`（R1-R4 / A1-A8）与 `design.md`（§1-§7）。纯前端，无 Rust 改动。
> 顺序即提交顺序；每阶段可独立验证。

## 阶段 0 · 前置阅读（不改代码）

注入清单见 `implement.jsonl`（本次不注入 `frontend/state-management.md`：178KB，远超注入上限）。
以下三份超 32KB，按需 grep 局部读，不要整篇读：
`frontend/quality-guidelines.md`、`frontend/api-layer.md`、`frontend/state-management.md`
（后者直接 grep `errorProjectId` / `#14` / `可见` 取相关段落，收尾时向它追加本任务的新约定）。

- [ ] 读 `components/DebugPanel.tsx` 全文（改点）
- [ ] 读 `store/debug/consoleSlice.ts` / `panelSlice.ts` / `sessionSlice.ts`（归属与既有惯用法）
- [ ] 读 `runner/sessionVisibility.ts`（唯一判定的落点与注释风格）
- [ ] 读 `exec/debugConsole.ts` / `exec/nativeDebug.ts`（失败出口与调用点）
- [ ] `rg -n "errorProjectId" src --include=*.ts --include=*.tsx`（照抄的惯用法，不要另发明）

**门禁**：能指出「归属该写在哪、判定该写在哪、失败出口该写在哪」三处位置，且都在既有模块内（不新建目录）。

---

## 阶段 1 · store：行携带归属 + 盖戳上下文

- [ ] `runner/types.ts`：`ConsoleLine` 增 `projectId: ProjectId | null`（注释：写入时确定，读时过滤）
- [ ] `store/debug/types.ts`：`DebugConsoleSlice` 增 `consoleProjectId: ProjectId | null` 与
      `claimConsole(projectId: ProjectId): void`（注释：盖戳上下文，**永不清空行**）
- [ ] `store/debug/consoleSlice.ts`：
      - `pushConsole` 内部盖 `projectId: get().consoleProjectId`（签名不变，37 处写入点零改动）；
      - 推入后**按项目**裁剪：每个项目各留尾部 200 行（抽一个私有 `capPerProject()`，不要写两份过滤）；
      - `claimConsole` 只改上下文，不碰 `consoleLines`；
- [ ] `store/debug/sessionSlice.ts::resetSession`：改为**只清本项目行**（按 `consoleProjectId` 过滤），
      不再 `consoleLines: []` 整表清空
- [ ] `store/debug/sessionSlice.ts` 三处 `set({panelOpen: true, …})`（`start` / `startWithConfig` / `rerun`）：
      补 `consoleProjectId: projectId`

**验证**：`npx vitest run src/features/runner/store/debug`（既有 slice 用例需同步：原来断言“重置清空全部”的用例应改为“只清本项目”）

---

## 阶段 2 · 唯一判定 + 失败出口

- [ ] `runner/sessionVisibility.ts`：新增 `consoleLinesFor(lines, activeProjectId)`，
      与 `isSessionVisibleFor` 并列，注释说明两者关系（会话归属 / 行归属）+ 为何不能合并
- [ ] `exec/debugConsole.ts`：新增 `failDebugSession(failure)`（`design.md §2` 四步），
      内部复用 `pushBuildLogTail` 的行尾逻辑（抽一个 `tailLines()` 私有函数，两个入口共用，
      **不要复制 50 行裁剪逻辑**）
- [ ] 单测 `exec/__tests__/debugConsole.test.ts`（若已有则追加）：
      - 通知文案 = message；console 行 = detail 尾部且带正确 `projectId`；`error`/`errorProjectId`/`panelOpen`/`panelTab` 正确；
      - `detail` 为 `[]` 时不产生空行；
      - detail 超过 50 行时只保留尾部（与 `MAX_BUILD_LOG_TAIL_LINES` 同源）

**验证**：`npx vitest run src/features/runner/exec`

---

## 阶段 3 · 迁移调用点（行为不变，只换出口）

- [ ] `exec/nativeDebug.ts`：3 处 `notifyDebugError` → `failDebugSession`（构建抛错 / exit≠0 / 产物解析失败）
- [ ] `languages/java/debug.ts`：5 处 → `failDebugSession`（模块根守卫、选择器、launcher、bundle 安装、产物预检）
- [ ] `store/javaDebugStore.ts:187`：→ `failDebugSession`
- [ ] `exec/launch.ts::debugTarget`：`openPanel('console')` 前补 `claimConsole(ctx.projectId)`
- [ ] 保留 `notifyDebugError` 导出（仍被"非面板内"路径使用），但 native/java 两链路不再直接调用

**门禁**：`rg "notifyDebugError" src --include=*.ts -g '!**/__tests__/**'` 只剩 `debugConsole.ts` 自身的定义
（+ 若确有其它语言的合法调用，需在 PR 说明里逐个列出理由）。

---

## 阶段 4 · UI 门控

- [ ] `components/DebugPanel.tsx`：选择器改为 `consoleLinesFor(consoleLines, activeProjectId)`；
      console 分支改为「当前项目有行 → `<DebugConsolePane/>`；无行 → `<EmptyHint>No debug output yet for this project</EmptyHint>`」
      （**不再看 `session`**；会话页签保持原门控）
- [ ] 若 `DebugConsolePane` 直接读 store，则改为读同一选择器（避免渲染与“有没有行”判定两套过滤）
- [ ] 注释更新：说明「#14 的隔离由行归属承担；历史不得因切项目而丢失」

---

## 阶段 5 · 组件回归测试（本次 bug 的判别用例）

- [ ] 新增 `components/__tests__/DebugPanel.test.tsx`：
  - **无会话 + 当前项目有行 → 渲染行文本**（回退到 `session ?` 门控必须变红）；
  - 项目 B 有行、当前是 A → 不渲染 B 的行（#14 不回归）；
  - **切回 B → B 的行仍在并被渲染**（“不丢历史”的判别用例）；
  - 当前项目无行 → 新空态文案；
  - 有会话（同项目）→ 仍渲染 `DebugConsolePane`（成功路径不变）
- [ ] 变异验证两条：①门控改回 `session ?` → 第一条必须红；②在 `pushConsole`/`claimConsole` 里加“换项目清空”
      → “切回仍可见”那条必须红。两者都确认后再恢复。

**验证**：`npx vitest run src/features/runner/components/__tests__/DebugPanel.test.tsx`

---

## 阶段 6 · 真机验收（PRD A1-A3）

> 代码级接线已验证（`exec/__tests__/nativeDebug.test.ts`：构建失败 → stderr 原文进 console + 横幅 +
> 通知，并做了「删掉 claimConsole 即变红」的变异验证）。**UI 真机点击待人工确认**（需在 Neeko 里点 Debug）。

- [ ] **Go**：`go-demo` 对 `interview/interview_test.go` 点 Debug → Console 出现
      `interview/interview_test.go:131:14: conversion from int to string yields a string of one rune …`，
      面板横幅与通知给出同一摘要；面板自动打开且停在 Console 页签。
- [ ] **Rust**：任一 `cargo` 项目制造一处编译错误 → Debug → Console 出现 cargo 原文。
- [ ] **Java**：`learning-algorithm` 构造产物不可信（或直接在修好 `ensureJavaArtifacts` 后触发阻断）
      → Java 阻断消息出现在 Console（依赖兄弟任务的闸门先落地；若未落地，用 launcher 缺失场景替代验证）。
- [ ] **跨项目**：A 项目失败后切到 B（Console 为空态，不显示 A 的行）→ 切回 A，**A 的失败原文仍在**。
- [ ] **成功路径**：正常 Debug 一个通过的用例 → 会话页签行为与今天一致。

---

## 阶段 7 · 质量门与收尾

- [ ] `pnpm lint:fe`（含 `tsc --noEmit` 与护栏）
- [ ] `pnpm test:fe`
- [ ] `pnpm check:quick`
- [ ] spec 更新：把「console 归属按项目」写进 `.trellis/spec/frontend/state-management.md`
      （与 `errorProjectId` 的 #14 段并列），并补一条「失败路径必须走 `failDebugSession`」的禁止模式
- [ ] commit：`fix(debug): render pre-session failure evidence in the console pane`

---

## 评审要点（start 前请确认）

1. ~~换项目即清空历史行~~ —— **已按你的意见改为「不清空」**：行携带 `projectId`，切回仍可见；限长改为
   每项目 200 行。剩余需要你确认的是：`resetSession`（同项目的新一轮启动）**只清本项目行**，其它项目历史不动 —— 这个尺度可以吗？
2. **失败时强制切到 Console 页签**：会打断正在看 Frames 的用户（但失败时 Frames 本就为空）。已确认接受。
3. **`consoleProjectId` 与 `errorProjectId` 两个字段**：保持独立。已确认接受。
