# 设计：分支操作右键菜单

> 配套：`prd.md`（需求与验收）。行为基准：JetBrains IDEA 分支弹窗（用户指定）。

## 1. 架构总览与关键决策

| 决策 | 选择 | 理由 |
| --- | --- | --- |
| 菜单渲染 | 复用 `shared/components/ContextMenu`（已有接线不变） | 既有 `BranchSwitcherPanel` 已用共享组件；portal/夹紧/Escape 全部现成 |
| 菜单项构建 | 扩展现有纯函数 `buildBranchContextMenuItems`（`features/git/components/branchContextMenuItems.ts`） | 仿提交菜单先例：禁用判据是数据、可直测；禁用项类型上不带 `action` |
| 写操作编排 | 新增共享 hook `useBranchMenuActions`（`features/git/hooks/`） | 两宿主（Git 面板、状态栏）共用同一份写语义（成功刷新、失败 notify），只在 push/pull 回调上分叉；与 `useCommitContextMenu` 的 `runWrite` 同形 |
| 对话框 | 新增 `BranchActionDialogs.tsx`（`features/git/components/`），状态由 `BranchSwitcherPanel` 本地持有 | 面板已持有菜单锚点状态，dialog 状态同居一处最短；对话框组件独立文件避免面板继续膨胀（面板现 ~394 行） |
| 操作面传递 | 面板新增可选 prop `menuActions?: BranchMenuActions`（全部字段可选） | 宿主能力缺席 = 字段缺席 = builder 禁用对应项。沿用现有 `onNewBranch?` 约定（状态栏不传即不渲染），不新造门控机制 |
| Checkout | 保持现状：面板原有 `onCheckout` prop + 两宿主各自实现 | 不动已验证路径；新菜单的 Check Out 项复用它 |
| Push/Pull | Pull 复用 `useGitActions.handlePull`；Push 当前分支复用 `handlePush`，非当前分支新增 `handlePushBranch`（console run + 凭据对话框扩展分支上下文） | 凭据/console 基建只在 Git 面板宿主存在（Q3 决策）；状态栏宿主不注入 push/pull 回调 ⇒ 禁用 |
| Worktree 检出 | 菜单自带对话框（路径输入 + 分支只读展示），提交走 `gitApi.createWorktree(projectId, path, branchName, false)` | IDEA 形态即「指定路径、分支已定」；全局 `GitDialog` 无预设分支入参且quick 模式会新建同名分支，语义不合 |
| Merge/Rebase 后端 | `operations/branch.rs` 新增 `merge_branch` / `rebase_branch`；命令层无条件 `wait_status_fresh` 后再上抛结果 | 冲突时仓库留在进行态，必须让 status 快照先收敛，前端才 notify（Q4） |
| Push 后端 | `operations/sync.rs` 新增 `push_branch` / `push_branch_with_credentials`，复用 `exec_with_credentials` 与 `PushOutcome` 分类 | 与现有 push/pull 四件套同形；前端凭据重试链路零新协议 |
| 网络远程名 | push_branch 固定 `origin`（与现有 `push_args` 的 set-upstream 行为一致） | 不在本期做 remote 列表选择；`branchRefLabel` 的 remote 段仅用于 merge/rebase ref |
| 通知 | `notify(msg, 'error')`（`@/shared/store/notificationStore`），与提交菜单 hook 一致 | 应用统一出口；push/pull 沿用宿主 `onShowToast`（useGitActions 既有） |

## 2. 菜单项契约（builder）

`BranchContextMenuContext` 扩展为：

```ts
export interface BranchMenuActions {
  onCheckoutInNewWorktree?: (branch: GitBranchRef) => void; // 回调只负责开对话框（面板本地），签名见 §3
  onNewBranchFrom?: (branch: GitBranchRef) => void;          // 开对话框
  onPullCurrent?: () => void;
  onPushBranch?: (branch: GitBranchRef) => void;
  onMergeBranch?: (branch: GitBranchRef) => void;
  onRebaseBranch?: (branch: GitBranchRef) => void;
  onRenameBranch?: (branch: GitBranchRef) => void;           // 开对话框
  onDeleteBranch?: (branch: GitBranchRef) => void;           // 开确认框
}
```

对话框类回调由面板内部实现（设置 dialog 状态），不经宿主；直接执行类回调透传宿主（merge/rebase/push/pull 经 hook 组装后传入）。builder 的 ctx = `{ branch, currentBranch, onCheckout, onClose, onCopyName, actions: BranchMenuActions }`。

菜单顺序/分组/标签（对齐截图；分隔线位置与截图一致）：

| # | 标签 | 分组 | 启用判据 |
| --- | --- | --- | --- |
| 1 | Check Out | A | `!isCurrent` |
| 2 | Check Out in New Worktree | A | `branch.kind==='local' && !isCurrent && actions.onCheckoutInNewWorktree`（当前分支必被 git 拒绝：已被本工作区检出，故一并禁用） |
| 3 | New Branch from This Branch... | A | `actions.onNewBranchFrom`（任意 kind；startPoint=`branchRefLabel`） |
| 4 | Compare with Current Branch | A | 恒禁用（Q2） |
| 5 | Pull | B | `isCurrent && actions.onPullCurrent` |
| 6 | Push | B | `branch.kind==='local' && actions.onPushBranch` |
| 7 | Merge into Current Branch | C | `!isCurrent && currentBranch 非空 && actions.onMergeBranch` |
| 8 | Rebase Current Branch onto This Branch | C | `!isCurrent && currentBranch 非空 && actions.onRebaseBranch` |
| 9 | Rename Branch... | D | `branch.kind==='local' && actions.onRenameBranch` |
| 10 | Copy Branch Name | D | 恒可用（复制 `branchRefLabel`） |
| 11 | Delete Branch | D | `branch.kind==='local' && !isCurrent && actions.onDeleteBranch` |

视觉上禁用项沿用 `ContextMenu` 的 disabled 样式（截图中 Pull 即灰显）。

## 3. 前端结构

### 3.1 `useBranchMenuActions`（`features/git/hooks/useBranchMenuActions.ts`，新）

```ts
export interface UseBranchMenuActionsOptions {
  commands: ProjectCommands | null;
  projectId: ProjectId;
  /** 写成功后刷新（git info + 分支列表随之更新） */
  onRefresh: () => void | Promise<void>;
  /** 仅 Git 面板宿主注入（console run + 凭据流）；状态栏不注入 ⇒ Pull/Push 禁用 */
  onPullCurrent?: () => void;
  onPushBranch?: (branch: GitBranchRef) => void;
}

export interface BranchMenuActionHandlers {
  submitNewBranchFrom: (branch: GitBranchRef, name: string) => Promise<boolean>;
  submitRename: (branch: GitBranchRef, newName: string) => Promise<boolean>;
  submitDelete: (branch: GitBranchRef, force: boolean) => Promise<'ok' | 'unmerged' | 'error'>;
  submitCheckoutInNewWorktree: (branch: GitBranchRef, path: string) => Promise<boolean>;
  onMergeBranch: (branch: GitBranchRef) => void;
  onRebaseBranch: (branch: GitBranchRef) => void;
}
```

- `commands === null` 时返回 `null`（宿主据此不传 `menuActions`，菜单只保留 Checkout/Copy）；对话框类字段由面板用本地状态包装 handlers 生成（builder 只需要「开对话框」回调，见 §2）。
- `runWrite(action, { successMessage? })`（仿 `useCommitContextMenu`）：成功 → `await onRefresh()` 返回 true；失败 → `notify(String(err), 'error')` 返回 false。不弹成功 toast（与提交菜单先例一致；push/pull 的成功 toast 在其宿主处理器内）。
- `submitDelete`：`force=false` 先删；错误信息含 `not fully merged` → 返回 `'unmerged'`（不 notify，由对话框切强制删除态）；其它错误 notify 并返回 `'error'`；`force=true` 路径错误一律 notify + `'error'`。
- `submitCheckoutInNewWorktree`：调 `createWorktree(projectId, path, branch.name, false)`（`gitApi` 直调，仿 `GitDialog` 既有先例）→ 成功后 `onRefresh()`。仅 local 分支会走到（builder 已门控）。
- `onMergeBranch/onRebaseBranch`：`void runWrite(() => commands.mergeBranch(branchRefLabel(branch)))` 同理 rebase。

### 3.2 对话框（`BranchActionDialogs.tsx`，新）

由面板本地状态驱动，props 为受控形态（仿 `CommitActionDialogs`）：

```ts
export type BranchActionDialogState =
  | { kind: 'new-branch-from'; branch: GitBranchRef }
  | { kind: 'rename'; branch: GitBranchRef }
  | { kind: 'delete'; branch: GitBranchRef }
  | { kind: 'checkout-worktree'; branch: GitBranchRef };
```

- **New Branch from**：`Input` 分支名（trim 非空才可提交，回车提交），正文提示起点 ref；提交中禁用按钮。
- **Rename**：`Input` 预填本地名（`branch.name`），trim 非空且 ≠ 原名才可提交。
- **Delete**：两阶段。阶段一文案「Delete branch '<name>'?」+ Delete（danger）；`submitDelete(b,false)==='unmerged'` → 阶段二文案增加「该分支尚未合并，强制删除将丢失未合并的提交。」+ 按钮变 `Force Delete`（danger），再调 `submitDelete(b,true)`；`'ok'` 关闭，`'error'` 保持打开（宿主已 notify）。
- **Checkout in New Worktree**：路径 `Input`（trim 非空），正文只读展示分支名；提交调 `submitCheckoutInNewWorktree`。
- 各对话框本地 `busy` 状态；失败保持打开（hook 已 notify）。组件用 `@/ui/Dialog` 等原语，不另造弹窗系统。

### 3.3 面板与宿主接线

- `BranchSwitcherPanel`：新增可选 prop `menuActions?: BranchMenuActions`（§2 定义）与 `handlers?: BranchMenuActionHandlers`（对话框提交面）。`contextMenuItems` 的 useMemo 改为组装 `actions`：对话框类回调 = `() => { setDialog(...); setContextMenu(null); }`，merge/rebase/push/pull = handlers/props 透传。渲染 `<BranchActionDialogs dialog={dialog} ... />` 于根部（Radix portal，不受 popover 裁剪）。
- `BranchInfo`：新增可选 prop `menuActions` + `handlers`，原样透传给面板。
- `GitCommitPanel`：`const branchMenu = useBranchMenuActions({ commands, projectId: project.id, onRefresh: handleRefreshBranchInfo 的等价刷新, onPullCurrent: handlePull, onPushBranch: handlePushBranch })`；`menuActions` 的对话框类字段由面板内部生成，故 GitCommitPanel 只传 `handlers` + `{ onPullCurrent, onPushBranch, onMergeBranch: branchMenu.onMergeBranch, onRebaseBranch }` 子集——具体形态定为面板 prop 单对象 `menuActions`（直接执行面）+ `handlers`（对话框提交面）两件套，GitCommitPanel 与状态栏各组装一次。
- `BranchStatusBarWidget` / `BranchItem`：`BranchItem` 已持有 `commands`（`useActiveProject`），在 widget 内组装 hook（`onRefresh` = 现有 refreshGitInfo 逻辑抽为回调）；不注入 push/pull。widget 新增 props 仅透传到面板，不改其触发/定位逻辑。
- `useGitActions`：新增 `handlePushBranch(branch: GitBranchRef)`——当前分支走既有 `handlePush` 语义（plain push），非当前分支走 `runNetworkOp('push', runId => commands.pushBranch(branch.name, runId), 'Pushed successfully')`；凭据对话框状态 `CredentialDialogState` 增加 `branchName?: string`，`handleCredentialSubmit` 按其分流 `pushBranchWithCredentials`（保留 `setUpstream=false` 语义不变）。

### 3.4 `ProjectCommands` 与 `gitApi`

- `shared/types/project.ts` 的 `ProjectCommands` 增补：`renameBranch(oldName, newName)`、`mergeBranch(refLabel)`、`rebaseBranch(refLabel)`、`pushBranch(branchName, consoleRunId?)`、`pushBranchWithCredentials(branchName, username, password, consoleRunId?)`；`deleteBranch` 签名扩为 `(branchName, force?)`。
- `commandFactory.ts` 对应委托（`workspace` 捕获，与既有方法同形）。
- `gitApi.ts` 新增：`mergeBranch(workspace, ref)`→`invoke('merge_branch',{workspace, branchRef: ref})`（参数名 `branchRef`）；`rebaseBranch` 同形；`pushBranch(workspace, branchName, consoleRunId?)`→`invoke('push_branch',{workspace, branchName, consoleRunId})`；`pushBranchWithCredentials` 同形加 username/password；`renameBranch` 已存在。

## 4. 后端契约

### 4.1 Operations（`common/git/operations/`）

`branch.rs`：

| 函数 | 实现 |
| --- | --- |
| `merge_branch(transport, work_dir, branch_ref)` | 校验 ref → `git merge <ref>` → `invalidate_caches` |
| `rebase_branch(transport, work_dir, branch_ref)` | 校验 ref → `git rebase <ref>` → `invalidate_caches` |

`sync.rs`：

| 函数 | 实现 |
| --- | --- |
| `push_branch(transport, work_dir, branch_name, hooks)` | 校验名 → 查 upstream（`rev-parse --abbrev-ref <name>@{upstream}`）→ 有：`push origin <name>`；无：`push -u origin <name>` → streaming 执行，错误走既有 `classify_git_error` |
| `push_branch_with_credentials(transport, work_dir, branch_name, username, password, hooks)` | 同参数构造后走既有 `exec_with_credentials` |

校验：新增 `support.rs::normalize_branch_ref(input) -> Result<String>`——拒空串、`-` 前缀、含空白或控制字符（语义与既有 `normalize_commit_hash` 同族，独立函数不复用以免误伤合法 hash 形态）。merge/rebase 的 ref 与 push_branch 的 name 走同一校验。

### 4.2 命令层（`git/commands/`，红线 6：只校验+调度）

- `branch.rs`：`merge_branch(workspace, branch_ref)` / `rebase_branch(workspace, branch_ref)`——`resolve_workspace_target` → operations → **无条件** `wait_status_fresh` → 再 `map_err` 上抛（成功失败都收口快照，Q4）。
- `sync.rs`：`push_branch(workspace, branch_name, console_run_id)` / `push_branch_with_credentials(...)`——`begin_git_run` 单飞槽（与 push/pull 同一装配点）→ operations。成功后与既有 push 一致不额外 `wait_status_fresh`（push 不改本地工作区；既有 push 命令亦如此）。
- `lib.rs` 的 `neeko_invoke_handler!` 注册 `merge_branch` / `rebase_branch` / `push_branch` / `push_branch_with_credentials`（紧邻既有 branch/sync 组）。

### 4.3 数据流

```
右键 BranchSwitcherPanel 行 → setContextMenu（已有）
  → buildBranchContextMenuItems({branch, currentBranch, actions…})
  → <ContextMenu>
点击项:
  ├─ Check Out → 既有 onCheckout（宿主）
  ├─ Check Out in New Worktree / New Branch from / Rename / Delete → 面板 setDialog
  │     → BranchActionDialogs submit → handlers.* → useBranchMenuActions.runWrite
  │         → commands.* → gitApi → Rust 命令 → operations
  ├─ Pull → handlePull（既有）  Push → handlePush / handlePushBranch（console+凭据）
  ├─ Merge / Rebase → runWrite(commands.mergeBranch/rebaseBranch(refLabel))
  └─ Copy Branch Name → clipboard（既有）
runWrite 成功 → onRefresh()；失败 → notify(String(err),'error')（delete 未合并走 'unmerged' 分支除外）
```

## 5. 边界与取舍

| 场景 | 处理 |
| --- | --- |
| 右键当前分支 | Check Out / Merge / Rebase / Delete / Check Out in New Worktree 禁用；Pull（宿主有）、Push、New Branch from、Rename、Copy 可用 |
| remote 分支行 | Check Out（既有 `--track -b`）、New Branch from、Merge、Rebase、Copy 可用；Pull/Push/Rename/Delete/Worktree 禁用 |
| detached HEAD（`currentBranch` 为空） | Merge/Rebase 禁用（无「当前分支」可落）；其余照常 |
| worktree 单元激活 | 面板触发器既有门（`canSwitchBranch`）拒绝打开，本菜单不出现——行为不变 |
| 宿主无 commands（status bar 无 push/pull） | 对应项禁用；对话框类项在状态栏同样可用（dialog 由面板渲染、写走 commands），push/pull 除外 |
| merge/rebase 冲突 | 命令层先 `wait_status_fresh` 再报错；前端 notify；仓库留在进行态由既有冲突 UI/编辑器处理；rebase 的 ours/theirs 标签相反为已知局限（Q4） |
| merge/rebase 时工作树脏 | git 自身拒绝并报错 → notify，无预检（与 cherry-pick 先例一致） |
| delete 未合并 | `-d` 失败且错误含 `not fully merged` → 对话框阶段二强制删除（§3.2） |
| push_branch 无 upstream | `push -u origin <name>`；已有 upstream 则 `push origin <name>`（远端名恒 `origin`，与既有 set-upstream 一致） |
| 无 remote 的仓库点 Push | git 报错 → 既有 classify/notify 路径，不静默 |
| 对话框提交失败 | 保持打开允许修正；提交中禁用按钮防重复 |

## 6. 测试策略

### 前端（Vitest + RTL）

- `branchContextMenuItems.test.ts`（扩展）：截图顺序/分组全表；kind×current×actions 缺席的完整禁用矩阵；禁用项无 `action`；每项触发对应回调。
- `useBranchMenuActions.test.ts`（新，renderHook + 注入 mock `ProjectCommands`）：merge/rebase 成功调命令+`onRefresh`、失败 notify；rename/new-from 成功关框语义（返回 true）；delete 三态（ok / unmerged 映射 / error notify）；worktree 提交调 `createWorktree`（mock gitApi）；`commands=null` 返回 null。
- `BranchActionDialogs.test.tsx`（新）：四种对话框提交（trim、回车、busy 禁用）；delete 两阶段切换（unmerged → Force Delete 文案与二次调用 force=true）。
- `BranchSwitcherPanel.test.tsx`（扩展）：右键行渲染全表、点击 Merge/Delete 等触发面板组装的回调/开框；无 `menuActions` 时仅 Checkout/Copy 可用。
- `commandFactory.test.ts`（扩展）：新方法 invoke 名与载荷（workspace 捕获、`branchRef` 参数名、deleteBranch force 透传）。
- `useGitActions.test.ts`（扩展）：`handlePushBranch` 非当前分支走 `pushBranch`；凭据重试保留 branchName 走 `pushBranchWithCredentials`。

### 后端（`cargo test`，真实临时仓库，`tempdir()` 推导路径——红线 13；换行断言守红线 11）

- `merge_branch`：fast-forward 合并后 HEAD 指向目标提交；冲突合并返回 Err 且仓库处于 merging 态（`MERGE_HEAD` 存在 / index 有 unmerged）。
- `rebase_branch`：当前分支提交被重写到目标 ref 之上（父链断言走 `rev-list`/`merge-base --is-ancestor`，不做字节断言）。
- `push_branch`：推到本地 bare remote（既有 sync 测试的测试基建若支持 file remote 则复用；upstream 缺失走 `-u` 分支的断言以 bare 侧 ref 存在为准）。
- `normalize_branch_ref`：空串 / `-x` / 空白 / 控制字符 → Err；`feat/x`、`origin/main` → Ok。

### 变异验证点

- builder 去掉 `kind==='local'` 判据 → remote 行 Rename/Push 用例必须红；
- builder 去掉 `isCurrent` 的 Delete 判据 → 当前分支行用例红；
- `submitDelete` 去掉 `not fully merged` 映射 → unmerged 两阶段用例红；
- 命令层 merge 去掉「失败也 wait_status_fresh」→ 冲突后快照用例红（若该层无单测，以 operations 冲突态用例 + 代码审查兜底）；
- `push_args` 误用当前分支名替代目标分支名 → bare remote 目标 ref 断言红。


## 7. 增补：Git Log ref 树分支行（2026-12-16 范围扩展）

范围决策（用户确认）：仅 `GitLogRefSidebar` 的分支行（locals + remotes）；`BranchFilterMenu`、tags 行、文件夹行、HEAD 行不加菜单；右键不改变当前日志过滤（左键 `onSelectRef` 语义不变）。

| 件 | 做法 |
| --- | --- |
| ref→分支引用转换 | `GitRefEntry.kind` 已区分 local/remote/tag：新增纯函数 `branchRefFromRefEntry(entry): GitBranchRef \| null`（`log-page/refTreeUtils.ts`）：local→`{kind:'local',name}`；remote→按第一个 `/` 切分 `origin/<name...>`（无 `/` → null）；tag→null。单测直测三态 |
| 行级触发 | `TreeContext` 增可选 `onBranchContextMenu?: (entry, position) => void`；`RefRow` 增 `onContextMenu`：`preventDefault` 后回调，**不**调用 `onSelectRef`；仅 `entry.kind !== 'tag'` 的行挂载（tags 在 sidebar 用同一 `RefRow`，靠 kind 门控） |
| sidebar | 新增可选 prop `onBranchContextMenu?: (branch: GitBranchRef, position) => void`；ctx 回调内用 `branchRefFromRefEntry` 转换，null 则不开菜单。`currentBranch` 取 `tree.current_branch ?? ''`（既有 ctx 已有） |
| 控制器 | 新增 `hooks/useBranchContextMenu.ts`（仿 `useCommitContextMenu`）：内部组合 `useBranchMenuActions({commands, projectId, onRefresh})`（不注入 push/pull ⇒ Pull/Push 禁用）+ checkout（`commands.checkoutBranch` + `onRefresh`，失败 notify）；状态 = 菜单锚点（branch+position）+ dialog 态；`items` 经 `buildBranchContextMenuItems` + `buildEffectiveBranchMenuActions` 组装（对话框类回调开本地 dialog） |
| Host | 新增 `components/BranchContextMenuHost.tsx`（仿 `CommitContextMenuHost`）：渲染 `<ContextMenu>` + `<BranchActionDialogs>`，入参为控制器展开 props |
| 装配 | `useGitLogPanelData` 实例化控制器（`onRefresh: handleRefresh`——已含 refTree + commits 刷新；projectId 由该 hook 既有参数取），返回 `branchMenu`；`log-page/GitLogPanel.tsx` 把 `onBranchContextMenu={branchMenu.openMenu}` 传给 `GitLogRefSidebar`，面板根渲染 `<BranchContextMenuHost {...branchMenu} />`（紧邻既有 `CommitContextMenuHost`） |
| 不动 | `BranchSwitcherPanel` 既有本地 dialog 接线保持不变（已验收）；`BranchFilterMenu` 不动 |

写后刷新：merge/rebase/rename/delete/new-from/checkout 成功后走 `handleRefresh`（refTree.current_branch 与分支列表随之更新）；worktree 检出成功同样刷新（当前 revision 过滤不变）。
