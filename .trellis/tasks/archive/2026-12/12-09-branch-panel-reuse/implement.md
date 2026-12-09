# 执行计划

TDD 顺序：先写判据（红）→ 实现（绿）→ 迁移调用点 → 收尾。

## Step 1 — 上拉定位纯函数（红 → 绿）

1. 新建 `src/shared/utils/__tests__/popoverPosition.test.ts`（或扩到既有测试文件）：
   - `bottom === innerHeight - rect.top + gap`
   - 左侧溢出 ⇒ 夹到 `padding`
   - 右侧溢出 ⇒ `left = innerWidth - width - padding`
   - 正常位置不动
2. 在 `popoverPosition.ts` 实现 `getUpwardPanelPosition`。

验证：`npx vitest run src/shared/utils`（红 → 绿）。

## Step 2 — 菜单换成共享组件（红 → 绿）

1. 在 `BranchSwitcherPanel.test.tsx` 加判据：
   - 底部右键：菜单 `top + 高度 <= innerHeight`（AC1）
   - 面板内不存在 `fixed ... style` 的手写菜单节点与全屏背板（AC2，用 `data-testid` 或 portal 归属断言）
   - `Compare/Merge/Rebase/Delete` 均 `disabled`（AC3）
   - Escape 关菜单后面板仍在；再 Escape 关面板（AC4）
2. `BranchSwitcherPanel`：删手写菜单块 + 背板，改用 `shared/components/ContextMenu`。

验证：`npx vitest run src/features/git/components/__tests__/BranchSwitcherPanel.test.tsx`。

## Step 3 — 宿主迁移到 `getUpwardPanelPosition`

1. `BranchStatusBarWidget`：删 `panelStyle` state，改 `useLayoutEffect`（测量 + `resize` 重测）写 style。
2. `ProjectSwitcherItem`：内联公式 → 函数调用（注释同步）。
3. `LspSlotItem` / `PromptsStatusSection` / `useLspStatusMenus`：纯公式替换。

验证：`npx vitest run src/features/status-bar src/features/git`。

## Step 4 — 规范与收尾

1. `.trellis/spec/frontend/status-bar.md` 硬性规则 5：改写为「调 `getUpwardPanelPosition`」，
   写清为什么禁止内联公式（9 份拷贝的来源）。
2. `pnpm check:quick`（含 `check_ui_style_tokens` / `check_component_size`）。
3. 必要时跑 `pnpm test` 全量。

## 回滚点

- Step 2 单独可回滚（只动菜单，不动定位）。
- Step 3 按文件粒度回滚：`BranchStatusBarWidget` 与其余 4 处互不依赖。

## 检查清单（评审用）

- [ ] 没有新增「第三套」菜单视觉（无裸 `text-[12px]` 菜单项、无全屏背板）
- [ ] `innerHeight - rect.top` 字面量只出现在 `popoverPosition.ts` 一处
- [ ] 面板容器语言未变（`bg-bg-secondary` + `rounded-lg` + `shadow-xl`）
- [ ] 共享菜单的 `items` 里没有空 `action`（禁用的项也必须给出显式 `action: () => {}` 之外的表达）
