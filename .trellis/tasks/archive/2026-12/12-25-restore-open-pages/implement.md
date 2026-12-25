# 实施计划：应用重启恢复打开页面

## 执行顺序

### 0. 进入执行前检查

- [x] 用户审阅 `prd.md`、`design.md`、`implement.md` 并确认恢复范围。
- [x] 运行 `python3 ./.trellis/scripts/task.py validate`，确认任务上下文完整。
- [x] 用户确认后运行 `python3 ./.trellis/scripts/task.py start`；在此之前不改生产代码。
- [x] 实现前加载 `trellis-before-dev`，并按落点重新读取 `src/AGENTS.md` 与相关 `.trellis/spec/`。

### 1. 建立快照模型与纯函数（TDD Red → Green）

- [x] 先在 `src/shared/utils/__tests__/openPagesSnapshot.test.ts` 写失败用例：
  - 合法 file / browser / diff / session tab 的序列化字段；
  - file 内容、dirty 状态、composer 草稿、队列和一次性恢复字段不落盘；
  - `WorkspaceSession` 分量往返；
  - 未知版本、非法 kind、重复 id、幽灵布局 id、超长字段、超过 tab / 字节限制；
  - `lastTabActivation` 只保留仍属于对应空间的 tab。
- [x] 新增 `src/shared/utils/openPagesSnapshot.ts`：
  - 定义 `PersistedOpenPagesSnapshot` / tab DTO；
  - 实现 `serializeOpenPagesSnapshot`、`parseOpenPagesSnapshot`、`readOpenPagesSnapshot`、`writeOpenPagesSnapshot`；
  - 用 `WorkspaceSession.of` 和 `tabSpaceKeyOf` 处理地址；
  - 实现版本校验、字段裁剪、布局 sanitize 和 localStorage 错误隔离。
- [x] 让纯函数测试转绿；确认快照不包含任何内容型大字段或函数引用。

### 2. 收口 editorStore 的布局恢复端口

- [x] 先在 `src/shared/store/__tests__/editorStore.test.ts` 增加失败用例：
  - 恢复 layout 只接受现存 tab id；
  - pinned / docked / split / activeGroup 的映射保持；
  - 幽灵 active id 自动回落；
  - 无有效 tab 不制造空空间。
- [x] 在 `src/shared/store/editorStore.ts` 增加 `restoreLayout(tabKey, layout)`，单次 `set` 更新 `editorLayout`，不允许恢复路径直接 `setState` 改内部字段。
- [x] 复用 `healEditorLayout` 或抽出共享纯函数，避免恢复与渲染各自实现布局自愈。
- [x] 让 store 回归用例转绿。

### 3. 扩展 live session tab factory

- [x] 在 `src/features/live-sessions/utils/__tests__/sessionTabFactory.test.ts` 先补失败断言：terminal / Chat 重建返回实际 tab id，且沿用 stopped session 的 resume 载荷。
- [x] 修改 `recreateSessionTab` 返回 `Promise<string | null>`：
  - Chat 返回 `openAgentChatTab` 的 id；
  - terminal 返回 `createTerminalTabIn` 的 id；
  - 配额满或无法创建返回 `null`；
  - 保持现有调用方忽略返回值时的行为不变。
- [x] 保持恢复策略唯一：不得在页面恢复 hook 中手造 `taskCommand`、`resume` 参数或 tab data。

### 4. 实现一次性恢复编排

- [x] 先写 `src/app/hooks/__tests__/useOpenPagesRestore.test.ts`：
  - 无快照直接完成；
  - 等待 live session hydrate 后恢复；
  - 普通文件从磁盘读取并建立 tab；
  - terminal / Chat 按 session id、kind、workspace 匹配并调用 factory；
  - session 缺失、workspace 失效、文件读取失败只跳过单项；
  - actual tab id 映射后 layout / current tab 正确；
  - appView 恢复，恢复异常不会阻塞 completion。
- [x] 新增 `src/app/hooks/useOpenPagesRestore.ts`：
  - 只运行一次；
  - 有界等待 `useLiveSessionsStore.hydratedAt`；
  - 按空间并行读取文件，逐项 `Promise.allSettled`；
  - 构造安全 tab 后走 `editorStore.addTab` / domain factory；
  - 汇总 persisted → actual id 映射，调用 `restoreLayout`；
  - 最后设置合法 `appView`；
  - `finally` 标记完成并隔离异常。
- [x] 在 `useAppShellData` 接入恢复 hook，依赖现有 `sessionInitializing` 和 `hydrated`，不把页面恢复失败变成 SplashScreen 永久等待。
- [x] 处理 StrictMode：同一启动只允许一个 restore generation，卸载时丢弃迟到的异步结果。

### 5. 实现持续保存

- [x] 先写 `src/app/hooks/__tests__/useOpenPagesPersistence.test.ts`：
  - 未完成恢复时不写空快照；
  - editor / appView 变化按 debounce 保存最新快照；
  - localStorage 抛错不冒泡；
  - 卸载清理 timer 和 subscription。
- [x] 新增 `src/app/hooks/useOpenPagesPersistence.ts`：
  - 只在 restore complete 后订阅 `editorStore` 和 `appViewStore`；
  - 用快照结构签名过滤文件内容等无关变化；
  - 500ms debounce；
  - 统一通过 `serializeOpenPagesSnapshot` 写入；
  - 不把 live session 状态复制到本地，只保存 tab 上已有 session 引用。
- [x] 在 `useAppShellData` 以恢复 hook 的完成信号启用 persistence hook。

### 6. 跨模块回归与文档一致性

- [x] 检查 `useSessionBootstrap` 既有 active project/worktree 恢复不被页面恢复改写。
- [x] 检查 `sessionSurfaceSync`：恢复中的 terminal / Chat 没有新 session id 时不发送伪造 surface；新 session 绑定后沿用既有同步链。
- [x] 检查 `useConfirmExit`：dirty 文件仍按原协议提示；页面快照不保存 dirty 内容，也不绕过退出确认。
- [x] 检查恢复后再次切项目、切 worktree、关闭 tab、改布局都会更新快照。
- [x] 按实现结果更新 `prd.md` 验收勾选、`.trellis/spec/frontend/state-management.md` 中 editorStore / appView 持久化边界（如实现改变既有契约）。

### 7. 激活项目持久化（R5）

- [x] 先写失败用例（`src-tauri/tests/unit/storage_test.rs`）：
  - 局部保存保留 `active_project_id` / `worktree_state` / `sidebar_width`；
  - 激活项目切换后能往返；
  - 显式提供的字段仍然写入。
- [x] `StorageManager`：抽出 `project_sessions_of`；新增 `save_projects_preserving` 与
  `save_session_from_client`（合并写入）。
- [x] `app_state.rs` 的项目变更回调改用 `save_projects_preserving`。
- [x] `session/commands.rs::save_session` 改用 `save_session_from_client`。
- [x] `project/commands.rs::set_active_project` 更新内存槽后合并落盘（`run_blocking_result`，
  失败只 warn）。
- [x] 先写失败用例（`useSessionBootstrap.test.ts`）：`loadSession` 先落地 + 非 git 项目。
- [x] `useSessionBootstrap`：`await projectsReady`；激活态写在 git 早退之前。
- [x] 变异验证：去掉 `await projectsReady`、把早退回挪到 `setState` 之前 —— 两条用例分别变红。

## 验证命令

收尾按仓库规则运行一次：

```bash
pnpm check:quick
```

开发期间只在 TDD 红绿反馈确有需要时运行相关 Vitest 文件；不单独运行全集 `pnpm test` 或 `pnpm lint`。如涉及 Rust 文件，按仓库规则不把 `cargo test` 当作改动文件粒度检查，交由最终门禁覆盖。

## 归档时状态（2026-12-25）

- **自动化验证已完成**：`cargo test --lib`（4147 通过）、`cargo test --test unit`（128 通过）、
  `cargo fmt --check` / `cargo clippy --all-targets -- -D warnings` 干净；
  `pnpm test:fe`（1097 文件 / 10311 用例）、`pnpm check:quick`（33 条护栏）全绿。
- **真机验收未执行**：下方「手工验收」各项仍为未勾选，按用户指示先归档。
  若真机发现偏差，另立任务修复（本任务的代码与 spec 已同步，可直接作为修复基线）。

## 手工验收

- [ ] 首次启动 / 清空 `neeko.open-pages.v1`：保持现有欢迎页和默认布局。
- [ ] 打开文件、Browser、Diff、Agent Chat、终端、分屏 / pinned / dock，退出并重启：中心页、tab 集合和布局恢复。
- [ ] terminal / Chat session 已存在：恢复后使用对应 live session 的现有 resume 链；不产生重复旧 session 行。
- [ ] 删除文件、删除 worktree、删除 live session 后重启：对应 tab 被跳过，其余 tab 继续恢复。
- [ ] 写入损坏 JSON、未知版本、localStorage 失败：应用正常启动，页面回退，无未捕获异常。
- [ ] 有未保存文件时退出：原有确认弹框不变；重启后文件取磁盘版本。
- [ ] 切换项目 → 重启：回到该项目（含非 git 项目）；再改一次项目名 / 排序，重启后仍是它。
- [ ] 切换 worktree → 拖一次侧栏宽度 → 重启：激活单元与侧栏宽度都保留（验证「局部保存不重置」）。

## 风险点与回滚点

| 阶段 | 风险 | 回滚点 |
| --- | --- | --- |
| 快照模型 | DTO 漏带运行时字段或超过存储上限 | 只回滚 `openPagesSnapshot.ts`，旧应用无恢复记录即可启动 |
| session tab 恢复 | factory 返回 id 改动影响现有调用 | 保持返回值兼容，必要时回退为 `void` 外层包装 |
| editor layout | 恢复布局引用幽灵 tab 导致空 pane | `restoreLayout` 统一过滤并复用 heal；禁用恢复仍不影响现有渲染 |
| 启动时序 | 空 store 覆盖旧快照或迟到异步写入 | restore complete 闸门 + generation guard；卸载丢弃结果 |
| live session 未 hydrate | terminal / Chat 被跳过 | 有界等待；live session 入口仍可手动恢复 |
