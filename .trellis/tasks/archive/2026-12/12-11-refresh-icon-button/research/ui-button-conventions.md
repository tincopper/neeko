# Research — 本任务相关约定的摘录（2026-12-11）

> 为什么有这份文件：`component-guidelines.md`（122KB）、`state-management.md`（242KB）、
> `design-tokens.md`（42KB）都超过 `context_injection.max_file_bytes`（32KB），注入会被截断，
> 而本任务需要的那几段分散在文件中后段。这里只摘**判据原文 + 行号**，细则仍以原文件为准。

## 1. 面板工具栏与图标按钮（`.trellis/spec/frontend/component-guidelines.md:771-812`）

- 「四分顺序是契约：`[视图切换] [搜索（flex-1）] [数据源开关] [动作：主→次]`」
- 禁止用字符 `↻` 当刷新图标，统一 lucide `RefreshCw`。判据：

  ```tsx
  expect(within(refresh).getByTestId('icon-refresh')).toBeInTheDocument();
  expect(refresh.textContent?.trim()).toBe('');   // 反证：不能靠一个字符当图标
  ```

  **已知漏洞**：手写 `<svg>` 的 `textContent` 同样是空的，所以 `FilesPanelHeader`
  的 5 条 path 手写图标能通过这条判据 —— 本任务新增的护栏补上这一刀。
- 「图标按钮没有可见文字，`aria-label` 是唯一的可读来源；`aria-hidden` 的图标**不进**
  可访问名」⇒ `RefreshIconButton` 的图标必须 `aria-hidden`，名字只由 `label` 给。

## 2. 单一事实 / 禁止影子副本（`src/AGENTS.md` 红线 17 摘要）

> 禁止一方维护另一方资源态 / 状态的镜像。要判断「对方做了什么」，只能问对方的读接口。

本任务的应用：`RefreshIconButton` **不得**持有自己的 `busy` state —— 那会是
「刷新动作在飞」这个事实的第二份表示。`refreshing` 只能来自持有该动作的 hook / store。

同一原则在 `src/AGENTS.md`「状态管理原则」里的正向表述：

> 禁止冗余状态：能派生计算的状态不单独存储（用 `useMemo` 替代）

## 3. 样式 token（`.trellis/spec/frontend/design-tokens.md`）

- 禁止 `text-[13px]` / `text-[Npx]` 这类硬编码字阶，一律用 `text-micro` / `text-meta` /
  `text-ui` 等阶梯（`@theme inline` 桥接）。
- 禁止硬编码 hex（`text-[#3fb950]`）、暗色假设（`border-white/N`）、accent 底上的
  `text-white`。护栏：`tools/guards/checks/check_ui_style_tokens.py`。
- ⇒ `RefreshIconButton` 的几何只用 `size-*` / `gap-*` 与语义色类，不引入新 token。

## 4. 护栏框架形态（`tools/guards/checks/check_ui_style_tokens.py` 与
`check_search_scope_excludes_build_outputs.py`）

- 一个护栏 = `tools/guards/checks/check_<id>.py`，模块级 `GUARD = Guard(id, title, scopes,
  docs, fix_hint, …)` + `check(ctx) -> GuardResult`。`checks/` 目录本身就是注册表，
  新增文件即生效。
- 必须配 `tools/guards/tests/test_<id>.py`；反证用例是准入条件
  （`.trellis/spec/unit-test/mutation-verification.md`）。
- 扫描集为空必须判失败（防模式失效后静默通过）。

## 5. 质量门禁（根 `AGENTS.md` + `.trellis/spec/frontend/quality-guidelines.md`）

- `pnpm check:quick` **只在收尾跑一次**，不是每改一个文件跑一遍。
- 红绿观察用单个测试文件：`pnpm vitest related <file>`。
- 不主动跑 `pnpm check`（pre-push / CI 兜底）。
