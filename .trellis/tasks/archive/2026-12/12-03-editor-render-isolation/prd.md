# C1 编辑器渲染隔离：按键不再触发编辑器外重渲

父任务：`12-03-editor-typing-feel`（R1 的 A3/A4/A6）。轻量任务，PRD-only。

## Goal

文件 tab 内容变化（当前每键一次；C2 后为空闲回写）时，只让真正依赖内容的组件重渲：侧边栏会话列表、
编辑器分组布局的 heal 计算、`FileEditorView` 的 memo 不再被无关变化击穿。

## Requirements

- **A3** `useActiveSessionRefs`（`src/shared/hooks/useActiveSessionRefs.ts:30`）：不再订阅整个 `s.tabs`。
  改为 selector 产出**原始值键**（如 `chat:<id>|terminal:<id>`，由 `selectActiveSessionRefs` 派生），
  `Object.is` 即可判等；refs 数组由键 `useMemo` 还原，`NO_ACTIVE_SESSION_REFS` 单例语义保持。
  红线 17：仍只消费 `selectActiveSessionRefs` 这一份判据，不另造判定。
- **A4** `useEditorGroupLayout`（`src/features/editor/hooks/useEditorGroupLayout.ts:58,73`）：
  `healEditorLayout` / `fallbackEditorLayout` 只依赖 tab id 集合 → 以 id 键（原始值）作 memo 依赖，
  文件内容变化不再重算布局。`tabsById` 仍依赖 `allTabs`（下游需要 tab 对象）。
- **A6** `FileEditor.tsx:250` 的 `callbacks` 改为 `useMemo`，`FileEditorView` 的 `React.memo` 恢复有效；
  `onTogglePreview` 内联箭头改为 `useCallback`。

## Acceptance Criteria

- [x] 单测：只改某文件 tab 的 `content` → `useActiveSessionRefs` 返回**同一引用**、渲染次数不增（`renderHook` 计数）。
- [x] 单测：只改 tab 内容 → `useEditorGroupLayout` 返回的 `layout` 引用不变；增删 tab → 变化。
- [x] 单测：`useFileEditorViewCallbacks` 输入不变 ⇒ 返回同一引用；`canOpenInBrowser` 变化 ⇒ 新引用（memo 失效的直接根因）。
- [x] 现有 `useActiveSessionRefs.test.ts` / 布局相关测试全绿。
- [x] `pnpm check:quick` 绿（15 护栏通过，vitest related 通过）。

## Out of Scope

- store 写入频率（C2）。
- TabBar 内部渲染优化（C2 后内容不再每键写入，收益不足，YAGNI）。

## 实施要点

TDD：先写三条「引用稳定 / 渲染计数」失败测试 → 实现 → 重构。改前 Read `src/AGENTS.md`。
