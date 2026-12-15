# 执行计划：编辑器视图现场跨 unmount 保真

> TDD 强制：每步先写失败测试 → 单文件跑确认 Red → 实现 → 确认 Green。
> 开发中只跑**单个**测试文件观察红绿；收尾时跑**一次** `pnpm check:quick`。
> 提交信息用**英文**（`CONTRIBUTING.md` §Commit Message Guidelines）。

---

## Step 0 · 测试夹具：造出「布局盒」

`src/testing/layout.ts`（测试专用，不进生产 import 图）：

```ts
/**
 * 给 DOM 元素装上可读写的布局盒（jsdom 的 clientHeight / scrollHeight 恒 0）。
 * 返回一个 setter，便于测「隐藏（0）→ 可见」的切换。
 */
export function stubLayout(el: HTMLElement, init: { clientHeight: number; scrollHeight: number }): (next: Partial<{ clientHeight: number; scrollHeight: number }>) => void
```

- [ ] 实现用 `Object.defineProperty` 覆写 `clientHeight` / `scrollHeight`，`scrollTop` 可写可读
      （jsdom 里 `scrollTop` 本来可写，验证一下）。
- [ ] 自测 `src/testing/__tests__/layout.test.ts`：默认 0；`stubLayout` 后读值正确；setter 改值生效；`restore` 可还原。

**验证**：`pnpm vitest related src/testing/layout.ts`

---

## Step 1 · 纯判据（I1 / I3 的唯一实现）

`src/shared/utils/editorViewState.ts` 新增（不改现有 get/set/clear 签名）：

```ts
export function hasLayoutBox(viewport: number, content: number): boolean;
export function targetScrollTop(snapTop: number, viewport: number, content: number): number | null;
```

- [ ] **Red**：`src/shared/utils/__tests__/editorViewState.test.ts` 新增断言：
  - `hasLayoutBox(0, 100) === false`、`hasLayoutBox(100, 0) === false`、`hasLayoutBox(100, 200) === true`
  - `targetScrollTop(300, 0, 1000) === null`（**未测量 = 挂起，不得返回 0**）
  - `targetScrollTop(300, 100, 0) === null`
  - `targetScrollTop(300, 100, 1000) === 300`；`targetScrollTop(9999, 100, 1000) === 900`（clamp 到 max）
  - `targetScrollTop(0, 500, 200) === 0`（内容比视口短：max=0 是真实值）
  - 负数 snapTop → 0
- [ ] **Green**：实现两函数（`targetScrollTop` 复用 `hasLayoutBox`）。
- [ ] **变异验证**：把 `targetScrollTop` 的 `if (!hasLayoutBox(...)) return null;` 去掉（改成直接 clamp），
  「未测量」那条必须红；改回后绿。结论写进测试文件头注释。

**验证**：`pnpm vitest related src/shared/utils/editorViewState.ts`

---

## Step 2 · `useEditorViewSnapshot`：状态机 + 写守卫

`src/features/editor/hooks/useEditorViewSnapshot.ts`：

- [ ] **新参数**：`isActive: boolean`（`FileEditor` 传入）。在 `FileEditor` 里
      `useEditorViewSnapshot({ ..., isActive })`（`isActive` 已有，默认 `true`）。
- [ ] **Red**（先写测试，写在 `src/features/editor/hooks/__tests__/useEditorViewSnapshot.restore.test.ts`）：
  1. **A1 有布局就恢复**：`stubLayout(view.scrollDOM, { clientHeight: 200, scrollHeight: 2000 })`，
     预置快照 `{ scrollTop: 600, selection: anchor=7 }`，走 `handleCreateEditor(view)` →
     微任务后 `scrollTop === 600` 且 selection 恢复为 7。
  2. **A1 负例（未测量 → 挂起，不得 clamp 成 0）**：`scrollHeight: 0` → 触发后 `scrollTop` 仍为 0
     但**快照未被改写**（`getViewSnapshot(...).scrollTop === 600`）；随后 setter 把布局抬成
     `{ clientHeight: 200, scrollHeight: 2000 }` 且 `isActive` 变 true → 恢复成 600。
  3. **A2 隐藏期间不写（I1）**：布局 0 时 dispatch 选区变化 → 快照保持原值（不被写 0）。
  4. **A2 卸载不写**：布局 0（隐藏）时 unmount → 快照保持原值。
  5. **I2 恢复前不写**：有布局但尚未完成恢复（`pending`）期间 dispatch 变化 → 快照不被改写；
     恢复完成（`done`）后再 dispatch → 正常写入。
  6. **A3 变可见补恢复**：隐藏挂载（`isActive:false` 且布局 0）→ `isActive` 变 true + 布局就绪 →
     快照恢复。
  7. **R6 导航目标优先**：`consumeOnViewCreate()` 返回 true 时不恢复快照（既有语义保留）。
- [ ] **Green**：实现 design §2.2：
  - `restoreRef: 'pending' | 'done'`，初始 `'pending'`；`handleCreateEditor` 里重置 `'pending'`
  - `saveEditorSnapshot` 加两道守卫（`restoreRef` 与 `hasLayoutBox`）
  - `tryRestore` 走 `view.requestMeasure({ read: () => undefined, write: () => queueMicrotask(apply) })`，
    `apply` 内用 `targetScrollTop`；`null` 则留在 pending；复用 `isViewDestroyed(view)` 检查
      （`useNavigateGoal` 里那个类型的窄化可以抽到共享处，或本地复制，**不要**两处各自实现不同判据）
  - 触发入口：`handleCreateEditor` / `isActive` 变 true / `viewEpoch` 变化
  - `resetEditorRestored` 语义：置 `'pending'` 并触发 `tryRestore`（保持 reload 后可重放）
- [ ] **既有测试适配（不是放宽断言）**：
  - `useEditorViewSnapshot.composition.test.ts` 与 `useEditorViewSnapshot.rebind.test.ts`
    现在依赖「更新即写快照」。它们需要 1) 先 `stubLayout(view.scrollDOM, { clientHeight: 200, scrollHeight: 2000 })`
    2) 让 hook 进入 `done`（无快照时 `handleCreateEditor` 直接置 done；测试若不走 createEditor，
    需在测试里调 `handleCreateEditor`，**不要**在生产代码加「测试专用开关」）。
  - 逐条说明每个被改断言的**原因**（写在 PR 描述 / `git commit` body）。
- [ ] **变异验证**：
  - 去掉 `saveEditorSnapshot` 的 `restoreRef !== 'done'` 守卫 → 用例 5 必须红
  - 去掉 `hasLayoutBox` 守卫 → 用例 3 / 4 必须红
  - 把 `targetScrollTop` 换回 `Math.min(snap.scrollTop, max)` → 用例 2 必须红

**验证**：`pnpm vitest related src/features/editor/hooks/useEditorViewSnapshot.ts`

---

## Step 3 · 同族预览容器（R5）

- [ ] 新增 `src/features/editor/hooks/useScrollPortSnapshot.ts`（design §3 签名），
      内部同样：`restoreRef` 状态机 + `hasLayoutBox`/`targetScrollTop` 判据 + 触发（`active` / `generation`）。
- [ ] **Red**：`__tests__/useScrollPortSnapshot.test.ts`：
  - 有布局 → 恢复 `min(snap, max)`；
  - 无布局（`viewport = 0`）→ 挂起、快照不被改写；`active` 变 true + 布局就绪 → 恢复；
  - `save()` 在无布局 / 未恢复完成时 no-op；
  - `generation` 变化 → 重新 clamp 应用（markdown 内容变化语义）。
- [ ] **Green**：三组件改用该 hook，各自只保留 `ScrollPort` 构造：
  - `MarkdownScrollContainer`（`variant` 透传；`port()` 读自身 div；`active` 来自新 prop；
    `generation = content`）
  - `SvgPreview` / `InlineHtmlPreview`（`port()` 从 `iframe.contentWindow/document` 构造，
    load 前返回 `null`；`generation = load 计数`）
  - 删掉三处各自的 `getViewSnapshot` / `rAF clamp` / `setViewSnapshot` 直调（`rg "getViewSnapshot"` 只剩 hook 内部）
  - `FileEditorView` 新增 `isActive` prop（来自 `FileEditor`）并下传给 `MarkdownScrollContainer` /
    `JsonPreview` / `SvgPreview` / `InlineHtmlPreview`
- [ ] 三组件现有测试若断言旧的写/恢复时序，按新语义改并写明原因。

**验证**：`pnpm vitest related src/features/editor/components/MarkdownScrollContainer.tsx src/features/editor/components/SvgPreview.tsx src/features/editor/components/InlineHtmlPreview.tsx`

---

## Step 4 · 组合层接线：(症状 1 / 症状 2)

- [ ] **A4**：在 `features/editor/components/__tests__/FileEditor.compose.test.tsx` 补一条**真实接线**用例
  （该文件已挂真 `FileEditor`）：`stubLayout` 后挂载 → 选区/滚动变化 → `unmount`（模拟 Agent tab 抢走
  `PaneContent`）→ 重新挂载同一 `tabId` → 选区与 `scrollTop` 保持；并且**同项目另一条隐藏 file tab**
  （布局 0）在卸载时快照不被清零。
- [ ] **A5**：切项目等价于 `tabKey` 变化 → FileViewer 整套编辑器卸载 → 切回重建；
  用同一个 `useEditorViewSnapshot` 级用例覆盖「`tabKey = p1` 卸载 → 换 `tabKey = p2` 再换回 `p1`」
  重挂后恢复（snapshot 键含 tabKey，必须仍在）。
- [ ] 确认 `FileViewer` 的 `isActive` 传参正确（`tab.id === groupActiveTabId`），
      且它不会在 FileViewer 渲染（当前 PaneContent 分支）下恒为 false。

**验证**：`pnpm vitest related src/features/editor/components/FileEditor.tsx`

---

## Step 5 · 收尾

- [ ] **一次性** `pnpm check:quick`（eslint / tsc / fmt / 护栏 / 改动相关单测）。
- [ ] 手工验收（`pnpm tauri dev`）：
  - 同项目：开 file A、file B 与 agent-chat tab → 在 A 滚到中间并放光标 → 切 B 再切 A → 位置/光标在；
  - 切到 agent-chat 再切回 file A → 位置/光标在（症状 1）；
  - 项目 A ↔ B 互切 → A 的 file tab 位置/光标在（症状 2）；
  - Markdown 预览 / SVG / 内联 HTML 预览滚到中间 → 切 tab 再切回 → 位置在。
- [ ] spec 更新：
  - `.trellis/spec/frontend/state-management.md` 新增场景「编辑器视图现场：有布局盒才写 / 就绪屏障才恢复（2026-12-15）」，
    含三条不变量与「jsdom 恒 0 ⇒ 必须 stubLayout」的测试陷阱
  - `.trellis/spec/unit-test/frontend-testing.md` 常见错误补一条：jsdom 布局读恒 0 ⇒ 布局相关用例必须先造布局盒
- [ ] journal 记录（`add_session.py` 会在收尾流程里带 commit hash 写）。

**回滚点**：Step 2 与 Step 3 分别自成 commit（Step 2 是核心；Step 3 的预览容器可独立回滚）。

---

## 红线自查

| 红线 | 本任务如何满足 |
|---|---|
| 17 禁止影子副本 | 快照仍单份存于 `editorViewState` 模块级缓存；未新增 store 或其他镜像 |
| 12 路径身份唯一化 | 快照键继续用既有 `(tabKey, tabId, variant)`，不另造身份 |
| 3 阻塞 I/O | 不涉及 |
| 4/5 IPC/Event | 不涉及 |

## 风险与对策（实现时逐条确认）

| 风险 | 对策 |
|---|---|
| `requestMeasure` 微任务在 view 销毁后执行 | `isViewDestroyed(view)` 守卫（与 `useNavigateGoal` 同款） |
| 只有三条触发仍可能漏（如布局慢慢恢复） | 挂起只在事件触发重试；若手工验收发现慢布局，再补 `ResizeObserver`，本轮先不预先加 |
| 现有测试被写守卫打红 | 用 `stubLayout` 补夹具，**不改生产守卫**；每条改断言写明原因 |
| 预览 hook 抽象把 iframe 的 try/catch 丢掉 | `ScrollPort` 构造留在组件里，异常吞在组件；hook 不碰 DOM 特例 |
