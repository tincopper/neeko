# 执行计划：Git 日志提交右键菜单

> 本任务当前处于 **Phase 1 · Plan**：`prd.md` + `design.md` 已完成，等评审确认后再
> `python3 ./.trellis/scripts/task.py start .trellis/tasks/12-15-git-log-commit-context-menu` 进入 Phase 2。
>
> TDD 强制：每步先写失败测试 → 单个测试文件确认 Red → 实现 → 确认 Green。
> 开发中只跑**单个**测试文件；收尾跑一次 `pnpm check:quick`。commit message 用英文。
> 改 `src/**` / `src-tauri/**` 前先读对应 `AGENTS.md`（根文件硬指令）。

---

## Step 0 · 后端契约与纯函数（Rust）

- [x] `src-tauri/src/common/types.rs` 新增 `ResetMode { Soft, Mixed, Hard }`（`#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]`，`#[serde(rename_all = "lowercase")]`）；
- [x] `src-tauri/src/common/git/operations/support.rs`：
  - 把 `log_query.rs` 的 `normalize_commit_hash` 提升为 `pub(crate)`（判据不变：拒控制字符 / 空串 / `-` 前缀 / 空白），`log_query.rs` 改引用；
  - 新增 `pub(crate) async fn resolve_head_hash(transport, work_dir) -> Result<Option<String>>`（`rev-parse --verify --quiet HEAD`；exit 1 → `Ok(None)`；其它错误传播）；`has_head` 复用它。
- [x] **Red**：`common/git/operations/tests.rs`（或新子模块测试）：
  - `normalize_commit_hash`：空串 / `-x` / 含换行 / 含空格 → Err；40 位 hex、`HEAD~1` → Ok；
  - `resolve_head_hash`：unborn 仓库 → `Ok(None)`；有提交 → `Ok(Some(40 位 hash))`（真实临时仓库，`tempdir()` 夹具，红线 13）。
- [x] **Green**：实现并通过；`cargo test --manifest-path src-tauri/Cargo.toml normalize_commit_hash` / `resolve_head_hash`。
- [x] 变异验证：把 exit 1 当错误传播 → unborn 用例必须红。

**验证**：`cargo test --manifest-path src-tauri/Cargo.toml operations::tests`

---

## Step 1 · 后端操作与命令注册（Rust）

- [x] `common/git/operations/commit.rs`：
  - `reset_to_commit(transport, work_dir, commit_hash, mode: ResetMode)`：校验 hash → `git reset --soft|--mixed|--hard <hash>` → `invalidate_caches`；
  - `undo_commit(transport, work_dir)`：`git reset --soft HEAD~1` → `invalidate_caches`；
  - `create_tag(..., target: Option<&str>)`：Some 时校验 target → `git tag -a <name> -m <message> [<target>]`；
  - `get_head_hash(transport, work_dir) -> Result<Option<String>>`：复用 `resolve_head_hash`；
  - `cherry_pick` / `revert` 与 `branch.rs::checkout_detached` 改用 `normalize_commit_hash`（合法输入行为不变）。
- [x] **Red/Green**（真实临时仓库）：
  - `reset_to_commit`：soft（HEAD 前移、变更仍 staged）/ mixed（变更回到工作树）/ hard（工作树丢弃变更）三态各自断言；
  - `undo_commit`：HEAD 回退一父，原变更保留在 index；
  - `create_tag`：带 `target` 标签指向目标提交；不带 `target` 指向 HEAD；
  - `get_head_hash`：有提交返回完整 hash；unborn 返回 `None`。
- [x] `src-tauri/src/git/commands/commit.rs`：新增 `reset_to_commit` / `undo_commit` / `get_head_hash`；`create_tag` 增加 `target: Option<String>`；写命令成功调用 `wait_status_fresh(&state, &repo)`；
- [x] `src-tauri/src/lib.rs` `neeko_invoke_handler!` 注册 3 个新命令；
- [x] 变异验证：`reset_to_commit` 忽略 `mode`（恒 soft）→ 三态用例红；`create_tag` 忽略 `target` → target 用例红。

**验证**：`cargo test --manifest-path src-tauri/Cargo.toml git::`（或定向测试名）+ `cargo test --manifest-path src-tauri/Cargo.toml operations::tests`

---

## Step 2 · 前端类型 / API / ProjectCommands 接线

- [x] `src/shared/types/git.ts` 新增 `export type ResetMode = 'soft' | 'mixed' | 'hard';`（`features/git/types.ts` 已有 `export type { ... }` 列表，补 `ResetMode`）；
- [x] `features/git/api/gitApi.ts`：
  - `resetToCommit(workspace, commitHash, mode)` → `invoke('reset_to_commit', { workspace, commitHash, mode })`
  - `undoCommit(workspace)` → `invoke('undo_commit', { workspace })`
  - `getHeadHash(workspace)` → `invoke<string | null>('get_head_hash', { workspace })`
  - `createTag(workspace, name, message, target?)` → 增 `target: target ?? null`
- [x] `shared/types/project.ts` `ProjectCommands` 增补 `checkoutDetached` / `resetToCommit` / `undoCommit` / `getHeadHash`，并更新 `createTag` 可选 `target`；
- [x] `features/project/hooks/use-active-project/commandFactory.ts` 委托上述方法；
- [x] **测试**：`commandFactory.test.ts` 补新方法 invoke 名称与载荷断言（`reset_to_commit` 含 `mode`、`create_tag` 含 `target`、`get_head_hash`、`checkout_detached`）。

**验证**：`pnpm vitest run src/features/project/hooks/use-active-project/__tests__/commandFactory.test.ts`

---

## Step 3 · 菜单项 builder + 文本格式（纯函数 TDD）

- [x] `features/git/components/commit-menu/formatCommitForAgent.ts`：`formatCommitForAgent(commit)` → `` `Commit: ${hash}\n${message}` ``；
- [x] `features/git/components/commit-menu/commitContextMenuItems.ts`：`findChildCommit` + `buildCommitContextMenuItems(ctx)`，按 `design.md` §2.2 输出 21 项 + 分隔线；
- [x] **Red**：
  - `formatCommitForAgent.test.ts`：格式断言（含多行 message）；
  - `commitContextMenuItems.test.ts`（仿 `branchContextMenuItems.test.ts`）：
    - 顺序与分组（分隔线位置）对齐截图；
    - P0 项在默认上下文全部带 `action`；
    - merge commit → Revert 禁用；非 HEAD → Undo 禁用；根提交 → Undo / Go to Parent 禁用；
    - 父提交不在 `commits` → Go to Parent 禁用；无子提交 → Go to Child 禁用；
    - P1/P2 10 项恒 `disabled: true` 且无 `action`；
    - 点击 action 调用对应回调并传入当前 commit。
- [x] **Green**：实现并通过；`pnpm vitest run src/features/git/components/commit-menu/__tests__/`
- [x] 变异验证：删掉 `isHead` 判据 → 非 HEAD Undo 用例红；删掉 merge 判据 → merge Revert 用例红。

**验证**：`pnpm vitest run src/features/git/components/commit-menu/__tests__/commitContextMenuItems.test.ts`

---

## Step 4 · useHeadHash + useCommitContextMenu hook

- [x] `features/git/hooks/useHeadHash.ts`：`useHeadHash(commands, refreshKey)` → `{ headHash, refresh }`（`commands.getHeadHash()`；失败收敛为 `null`；seq/cancel 防过期响应）；
- [x] `features/git/hooks/useCommitContextMenu.ts`：按 `design.md` §2.3 实现状态 + 动作 + `runWrite` + 对话框提交；
- [x] **Red**（`renderHook` + `act`，mock `ProjectCommands` / `insertToSessionAgent` / `useCopyToClipboard` / `notify`）：
  - cherry-pick / checkoutDetached / revert / undoCommit 成功 → 命令被调 + `onRefresh` 被调 + `getHeadHash` 重拉；
  - 写失败 → `notify(String(err), 'error')`，不调 `onRefresh`；
  - add to agent context 成功 → `insertToSessionAgent` 收到 `formatCommitForAgent` 文本 + info 通知；
  - `insertToSessionAgent` 返回 `{ ok: false }` → 剪贴板兜底 + info 通知；
  - `openMenu` / `closeMenu` 状态流转；`items` 在无菜单时为空数组；
  - Go to Parent / Child → `onSelectCommit` 收到正确 hash；
  - 对话框提交：成功关闭返回 `true`；失败保持打开返回 `false`。
- [x] **Green**：实现并通过；`pnpm vitest run src/features/git/hooks/__tests__/useCommitContextMenu.test.ts`
- [x] 变异验证：`runWrite` 去掉 catch/notify → 失败通知用例红；`insertToSessionAgent` 失败不兜底 → 兜底用例红。

**验证**：`pnpm vitest run src/features/git/hooks/__tests__/useCommitContextMenu.test.ts`

---

## Step 5 · 对话框与 Host 组件

- [x] `features/git/components/commit-menu/CommitActionDialogs.tsx`：
  - New Branch（必填分支名，trim，空则禁用提交）；
  - New Tag（必填标签名 + 可选说明）；
  - Reset（`Radio name="reset-mode"`：soft / mixed 默认 / hard；hard 危险确认按钮 + 丢弃文案）；
  - 各对话框本地 `busy`，提交中禁用按钮；提交失败保持打开（错误由 hook `notify`）。
- [x] `features/git/components/commit-menu/CommitContextMenuHost.tsx`：`menu` 非空渲染 `<ContextMenu items position onClose>`；始终渲染 `<CommitActionDialogs>`（由 `dialog` 控制开关）；
- [x] **Red/Green**（`CommitActionDialogs.test.tsx`）：New Branch 提交 trim 后名称 / 空名禁用；New Tag 传 name+message；Reset 默认 mixed、切 hard 后确认按钮为危险样式并提交 `'hard'`。
- [x] 组件测试：`CommitContextMenuHost` 菜单项点击调用 action 且关闭；禁用项点击无效果。

**验证**：`pnpm vitest run src/features/git/components/commit-menu/__tests__/CommitActionDialogs.test.tsx`

---

## Step 6 · 底部 Git 日志面板接线

- [x] `components/log-page/CommitRow.tsx`：新增 `onContextMenu?: (position, commit) => void`；右键 `preventDefault` + `stopPropagation` + 未选中时 `onSelect(commit.hash)` + 回调坐标；
- [x] `components/log-page/CommitRowsList.tsx`：新增 `onCommitContextMenu` prop 并透传；
- [x] `hooks/log-page/useGitLogPanelData.ts`：装配 `useCommitContextMenu({ commands, workspace: WorkspaceSession.of(projectId, checkoutPath), commits: query.commits, onRefresh: handleRefresh, onSelectCommit: handleSelectCommit })`，返回 `commitMenu`；
- [x] `components/log-page/GitLogPanel.tsx`：传 `onCommitContextMenu={commitMenu.openMenu}` 给 `CommitRowsList`；根节点渲染 `<CommitContextMenuHost {...commitMenu} />`；
- [x] **Red/Green**：
  - `CommitRow` 右键：`preventDefault`、选中行、坐标回调；
  - 面板集成：右键行出现 `context-menu`；点击 Copy Revision Number 调剪贴板；点击 Cherry-Pick 调 `commands.cherryPick`；禁用项（如 Create Patch）点击无效果。
- [x] 适配既有测试（`CommitRowsList` / `GitLogPanel` 相关测试的新 props）。

**验证**：`pnpm vitest run src/features/git/components/log-page/__tests__/`（定向文件）

---

## Step 7 · History tab 接线 + 删除旧菜单

- [x] `components/gitlog/CommitListItem.tsx`：新增 `onContextMenu?: (position, commit) => void`；右键 `preventDefault` + `stopPropagation`；仅当 `!isSelected` 时调 `onSelectCommit`（避免已选中行被 toggle 折叠）；回调坐标；
- [x] `components/gitlog/CommitList.tsx`：新增 `onCommitContextMenu` prop 并透传；
- [x] `components/gitlog/GitLogPanel.tsx`：新增 `commands` / `workspace` props；内部 `useCommitContextMenu({ commands, workspace, commits, onRefresh, onSelectCommit })`；渲染 `<CommitContextMenuHost {...commitMenu} />`；`onCommitContextMenu` 传给 `CommitList`；
- [x] `components/GitControlPanel.tsx`：传 `commands` 与 `workspace={WorkspaceSession.of(project.id, activeCheckoutPath ?? null)}`；`onRefresh` 改传 `handleRefreshAll`；
- [x] 删除 `components/gitlog/CommitRowMenu.tsx`、`components/gitlog/useCommitMenu.ts`、`components/gitlog/__tests__/useCommitMenu.test.ts`；
- [x] **Red/Green**：
  - `CommitListItem` 右键：选中 + 坐标回调；已选中行右键不调 `onSelectCommit`；
  - History 面板集成：右键出现同一菜单（项与底部面板一致）；点击 Cherry-Pick 调命令。
- [x] 适配既有测试（`CommitList.test.tsx` 等新 props）。

**验证**：`pnpm vitest run src/features/git/components/gitlog/__tests__/CommitList.test.tsx`

---

## Step 8 · 收尾

- [x] 全局检查残留：`rg "CommitRowMenu|useCommitMenu" src` 为空；`rg "Coming soon" src/features/git` 为空；
- [x] 更新必要 spec（`.trellis/spec/` 相关页：如 frontend/interaction-patterns.md 若记录了菜单项约定）；
- [x] **只跑一次** `pnpm check:quick`，确认全绿；
- [x] `python3 ./.trellis/scripts/add_session.py --title "git log commit context menu" --commit "<hash>"`（按流程）；
- [x] 不主动提交代码（等待用户确认）。

---

## 回滚点

- Step 0–1（Rust）与 Step 2–7（前端）之间以 `git stash` / 分步 commit 可独立回滚；前端 builder 与 hook 是纯增量新文件，删除即可回到原状；
- 删除旧菜单（Step 7）之前先确认新菜单在两处列表均已接线并通过集成测试。


---

## 实施记录（偏差）

- `gitlog/GitLogPanel` 的 `workspace` 改为收 `projectId` + `checkoutPath` 并在面板内 `useMemo` 构造 `WorkspaceSession`（避免 `GitControlPanel` 逼近 300 行红线，也避免内联对象破坏 memo）。
- History tab 的 `onRefresh` 由 `refresh` 改为 `handleRefreshAll`（写后刷新 git info + log，与工具栏刷新同步）。
- 旧 `More actions` 按钮随 `CommitRowMenu` 一并删除（右键菜单取代，不再保留假入口）。
- 为让 `pnpm check:quick` 绿，顺手修复了 main 基线上 3 个 clippy `missing_const_for_fn`（`empty_page` / `single_commit_args` / `default_commit_log_limit` 加 `const`）与 `log_query/tests.rs` 1 个 unused import。
- 补充 Rust 单测 `reset_mode_serializes_lowercase_for_the_frontend_union` 钉住 `ResetMode` wire 形态（`"soft" | "mixed" | "hard"`）。

---

## 跟进修复（UI 反馈：不跟随鼠标 + 不美观）

- `shared/utils/contextMenuPosition.ts`（新）：纯函数 `computeContextMenuPosition` —— 挂载后按
  `getBoundingClientRect()` 真实尺寸定位（底部放不下优先翻到光标上方 `y - height`，再夹紧视口；
  首帧未测量时用 `itemCount * 28` 兜底）；7 个单测覆盖 fit / 右夹紧 / 上翻 / 下夹紧 / 超高 / 兜底 / 负坐标。
- `shared/components/ContextMenu.tsx`：移除 `items.length * 32` 粗估（长菜单会被误夹到屏幕顶部）；
  改为 `useLayoutEffect` 量真实尺寸 + `visibility: hidden` 首帧防跳；视觉改为紧凑行高
  （`py-1`、`text-ui`）、圆角 hover（`mx-1 rounded-sm`）、`shadow-xl`、`text-micro` 快捷键；
  新增 `ContextMenu.test.tsx`（4 例）锁定测量后定位。
- `commitContextMenuItems.ts`：21 项全部配 Lucide 图标（与参考截图对齐的视觉节奏）。
- spec `.trellis/spec/frontend/component-guidelines.md` 的 ContextMenu 小节补「量真实尺寸、禁止按条目数估算」。
