# 分支操作右键菜单

## Goal

为分支列表提供与用户截图（IntelliJ 风格分支菜单）一致的右键操作菜单，让用户不离开分支列表即可完成分支的切换、派生、同步、合并/变基与维护操作；未实现的项以禁用占位呈现（不写假动作）。覆盖范围：`BranchSwitcherPanel`（Git 面板 `BranchInfo` + 状态栏 `BranchStatusBarWidget` 共用同一菜单）以及 Git Log 面板左侧 ref 树（`GitLogRefSidebar`）的分支行（locals/remotes；工具栏 `BranchFilterMenu` 不加，tags/文件夹/HEAD 行不弹）。行为细节对齐 IDEA 分支弹窗既定行为（用户指定）。

截图菜单项（顺序与分组）：

1. Check Out
2. Check Out in New Worktree
3. New Branch from This Branch...
4. Compare with Current Branch
5. Pull（截图中为禁用态）/ Push
6. Merge into Current Branch / Rebase Current Branch onto This Branch
7. Rename Branch... / Copy Branch Name / Delete Branch

## 现状与约束（代码证据）

| 位置 | 现状 |
| --- | --- |
| `src/features/git/components/BranchSwitcherPanel.tsx` | 已有右键菜单（行 `onContextMenu` → `shared/components/ContextMenu`），但仅 5 项：`Checkout` / `Copy Name` 可用，`Compare with Current` / `Merge into Current` / `Rebase onto Current` / `Delete` 为 `disabled` 占位 |
| `branchContextMenuItems.ts` | 纯函数 builder `buildBranchContextMenuItems`（+ 单测），菜单项是数据、禁用判据可直测 |
| 面板宿主（共用同一面板） | `BranchInfo.tsx`（Git 面板 `AnchoredPopover`，持有 `onNewBranch/onNewWorktree/onCheckoutBranch/onFetch/onPull/onPush`）；`BranchStatusBarWidget.tsx`（状态栏，经 `features/status-bar/items/BranchItem.tsx`，当前只传 checkout，**无弹窗宿主**，`onNewBranch/onNewWorktree` 不传即底部动作栏不渲染） |
| 面板 props | 只有 `branches / currentBranch / favoriteBranches / aheadBehind / onCheckout / onToggleFavorite / onNewBranch? / onNewWorktree? / onClose`——**无 `ProjectCommands`**，写操作无法直接下发，需按宿主逐个接线（能力缺席即不渲染或禁用，不摆死按钮） |
| 其他分支列表 | Git 日志页 `log-page/GitLogRefSidebar.tsx`（ref 树）与 `log-page/BranchFilterMenu.tsx`（过滤器树）的分支行**无右键菜单**，点击语义是「按此 ref 过滤日志」 |
| 后端已有操作 | `common/git/operations/branch.rs`：`checkout_branch`（local 直切 / remote `--track -b`）、`create_branch(name, start_point)`、`delete_branch(-d/-D，仅本地)`、`rename_branch`、`create_and_switch_branch`；命令层 `git/commands/branch.rs`（`rename_branch` 已注册） |
| 前端已有 API | `features/git/api/gitApi.ts`：`checkoutBranch / createBranch / deleteBranch(force?) / renameBranch / createWorktree` 齐备；但 `ProjectCommands`（`shared/types/project.ts` + `commandFactory.ts`）**未暴露 `renameBranch`** |
| 缺失的后端操作 | **merge 分支 / rebase 分支：无任何后端命令**；现有 `push/pull` 只作用于当前分支 |
| 对话框基建 | 全局 `GitDialog`（`new-branch`/`new-worktree`，经 `useGitDialogRequest`）可开新建分支/工作树，但无「以某分支为起点/检出某分支」的预设入参；提交菜单已有先例对话框 `commit-menu/CommitActionDialogs.tsx`（New Branch 输入框形态）可参照 |
| 冲突处理 | 既有冲突面板按 merge 语义（`operations/conflict.rs` 注：rebase 下 `--ours/--theirs` 相反，rebase 场景不在既有范围）；merge/rebase 冲突的收场方式见 R7/R8 |
| 通知与刷新 | 统一 `notify(msg, 'error'|'info')`；写命令契约：后端 `types::wait_status_fresh` 收口（git-domain §10），前端成功后刷新 git info / 分支列表 |

参考先例：已归档任务 `12-15-git-log-commit-context-menu`——同栈提交右键菜单：共享 `ContextMenu`、纯函数 builder、共享 hook 编排写操作、`runWrite` 成功刷新+失败 notify、P0 可用项真实实现、其余项禁用占位。本任务沿用同一模式。

## Requirements

- [ ] R1 菜单项表：按截图顺序/分组实现全部 11 项（标签采用截图文案），禁用判据按分支种类（local/remote/current）与宿主能力派生，完整矩阵见 `design.md` §2。
- [ ] R2 Checkout：复用已有 `checkoutBranch`（含 remote `--track -b`）。
- [ ] R3 Check Out in New Worktree：以右键的已有本地分支新建 worktree 检出（对齐 IDEA：弹对话框指定 worktree 路径，分支预设为右键分支且不可改为新建）；remote 分支禁用（IDEA 对 remote 分支也不提供该项）。
- [ ] R4 New Branch from This Branch...：输入框对话框 → `createBranch(name, startPoint=该分支 ref)`。
- [ ] R5 Compare with Current Branch：本期禁用占位（真实双 ref 对比另开后续任务，见 Out of Scope）。
- [ ] R6 Pull / Push：Pull 仅当前 local 分支可用（复用既有 handler，其余禁用，与截图 Pull 灰显一致）；Push 任意 local 分支可用——当前分支走既有处理器，非当前分支新增后端 `push_branch`（无 upstream 时 `git push -u origin <name>`，否则 `git push origin <name>`），凭据流复用既有 `useGitActions` 的 console run + credentials 对话框；remote 行两者禁用；状态栏宿主无凭据/console 基建，Pull/Push 在该宿主禁用。
- [ ] R7 Merge into Current Branch：新后端 `merge` 操作（`git merge <ref>`），直接执行无确认框（Q4 按 IDEA）；当前分支行禁用；remote 行可用（merge `origin/<name>`）。
- [ ] R8 Rebase Current Branch onto This Branch：新后端 `rebase` 操作（`git rebase <ref>`），直接执行无确认框（Q4 按 IDEA）；当前分支行禁用；remote 行可用。冲突时仓库留在 rebase 进行态，ours/theirs 标签在既有面板中相反为已知局限（PRD 记明，不在本期修复冲突面板）。
- [ ] R9 Rename Branch...：输入框对话框（预填现名）→ `renameBranch`（需补 `ProjectCommands` 暴露）；仅本地分支（remote 禁用，对齐 IDEA）；当前分支可改名。
- [ ] R10 Copy Branch Name：已有，复制 `branchRefLabel`。
- [ ] R11 Delete Branch：对齐 IDEA——仅本地分支（含当前分支禁用：git 拒绝删除当前分支）；remote 行禁用（IDEA 对 remote 分支不提供删除）。确认对话框后先 `-d` 删除；若因未合并失败，对话框内提示并提供强制删除（`-D`）二次确认。
- [ ] R12 写后刷新与错误反馈：成功刷新分支列表/git info，失败 `notify(error)`；对话框提交中禁用防重复。
- [ ] R13 宿主能力缺席（无 `commands` 或未注入 push/pull 回调）时对应项禁用，不摆死按钮（与现有 `onNewBranch?` 约定一致）。
- [ ] R14 Git Log ref 树分支行：右键弹出与切换面板同一份菜单（同一 builder 与写编排，`useGitLogPanelData` 装配、刷新走既有 `handleRefresh` 含 refTree）；右键**不改变**当前日志过滤（左键过滤语义不变）；tags/文件夹/HEAD 行无菜单；该宿主无凭据/console 基建，Pull/Push 禁用（Checkout/Merge/Rebase/Rename/Delete/New-from/Worktree 可用）。

## Acceptance Criteria

- [ ] 分支行右键弹出截图同款顺序/分组的菜单，禁用项无 `action`（类型保证）；Git 面板与状态栏两宿主菜单一致（状态栏 Pull/Push 禁用）；Git Log ref 树分支行同样弹出（Pull/Push 禁用），tags/文件夹/HEAD 行不弹，右键不改变过滤。
- [ ] 每项可用判据有单测覆盖（builder 纯函数直测），关键写操作有 hook/组件测试。
- [ ] 写操作成功刷新、失败 notify 不静默；Local/WSL/SSH 经 `ProjectCommands` 同一路径。
- [ ] `pnpm check:quick` 通过。

## Out of Scope

- Compare with Current Branch 的真实实现（后端双 ref range-diff + 对比 UI 面）。
- 工具栏 `BranchFilterMenu` 的右键菜单（纯过滤选择器）、tags/文件夹/HEAD 行的菜单。
- 远程分支 rename/delete、交互式 rebase、push_branch 的多 remote 选择（固定 origin）。
- 快捷键绑定（截图无快捷键文案）。

## 已知局限

- rebase 冲突时既有冲突面板的 ours/theirs 标签相反（既有 `operations/conflict.rs` 声明的边界），本期只保证报错通知 + 仓库留在 rebase 进行态由编辑器/终端收场，不修复冲突面板语义。
- `push_branch` 的远端固定 `origin`，与既有 set-upstream 行为一致。
