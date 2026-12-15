# 设计：Git 日志提交右键菜单

> 配套：`prd.md`（需求与验收）。本文件只写技术边界、契约、数据流与取舍。

---

## 1. 架构总览与关键决策

| 决策 | 选择 | 理由 |
| --- | --- | --- |
| 菜单渲染 | 复用 `shared/components/ContextMenu`（声明式 `items`） | spec 硬性要求：指针锚定菜单禁止手写 fixed 定位；已解决 portal / 视口夹紧 / 超长滚动 / Escape / 外部点击 / 禁用项 a11y |
| 菜单项构建 | 纯函数 `buildCommitContextMenuItems(ctx)`（新 `components/commit-menu/`） | 仿 `branchContextMenuItems.ts`：两处列表共用同一份数据，禁用判据可单测；禁用项类型上不带 `action` |
| 动作编排 | 共享 hook `useCommitContextMenu`（新 `hooks/`） | 状态（菜单锚点 / 对话框）+ 写操作分发 + 刷新 + 通知集中一处，两处列表不复制逻辑 |
| 菜单位置 | 底部面板：`useGitLogPanelData` 装配；History tab：`gitlog/GitLogPanel` 装配 | 两处都持有 `commands` / `commits` / `onSelectCommit` / `onRefresh`，且不把 `GitControlPanel`（已 290 行）推过 300 行红线 |
| HEAD 判据 | 新后端命令 `get_head_hash`（`rev-parse --verify --quiet HEAD`）+ 前端 `useHeadHash` | Undo Commit / Edit Message 需要权威 HEAD hash；不能从 `refs_list` 猜（detached HEAD 不可靠）；History tab 不拉 ref tree |
| 写操作后端 | 新增 `reset_to_commit` / `undo_commit`；扩展 `create_tag(target)`；补 `checkout_detached` 到 `ProjectCommands` | 现有 `cherry_pick` / `revert` / `checkout_detached` / `create_branch(start_point)` 已可复用 |
| 写后刷新 | hook 内 `runWrite`：成功后 `await onRefresh()` + 重拉 HEAD；失败 `notify(String(err), 'error')` | 与既有写命令 `wait_status_fresh` 契约（git-domain §10）对齐；UI 不静默失败 |
| 对话框 | 新 `CommitActionDialogs.tsx`（New Branch / New Tag / Reset 模式） | 复用 `@/ui/Dialog` + `Input` + `Button` + `Radio`；不新造全局弹窗系统 |
| Add to Agent Context | `insertToSessionAgent(workspace, text)`（composer 优先 → CLI 终端，不提交） | 复用既有唯一投递编排；失败降级剪贴板 + 通知（对齐 `useInsertPromptToWorkspace` 的落地判据） |
| 通知 | `notify(message, 'error' \| 'info')`（`@/shared/store/notificationStore`） | 应用统一通知出口 |

---

## 2. 前端结构

### 2.1 新增文件（`src/features/git/`）

```
components/commit-menu/
├─ commitContextMenuItems.ts        ← 纯函数 builder + 判据 helper（可单测）
├─ formatCommitForAgent.ts          ← Add to Agent Context 文本格式（纯函数）
├─ CommitContextMenuHost.tsx        ← 渲染 <ContextMenu> + <CommitActionDialogs>
├─ CommitActionDialogs.tsx          ← New Branch / New Tag / Reset 对话框
└─ __tests__/
    ├─ commitContextMenuItems.test.ts
    ├─ formatCommitForAgent.test.ts
    └─ CommitActionDialogs.test.tsx
hooks/
├─ useCommitContextMenu.ts          ← 菜单状态 + 动作分发 + 写操作 + 刷新 + 通知
├─ useHeadHash.ts                   ← getHeadHash 读取（commands / 列表刷新触发）
└─ __tests__/useCommitContextMenu.test.ts
```

删除：

- `components/gitlog/CommitRowMenu.tsx`
- `components/gitlog/useCommitMenu.ts`
- `components/gitlog/__tests__/useCommitMenu.test.ts`（若只测旧 hook）

### 2.2 菜单项 builder 契约

```ts
// components/commit-menu/commitContextMenuItems.ts
export interface CommitContextMenuActions {
  onCopyRevision: (commit: CommitEntry) => void;
  onAddToAgentContext: (commit: CommitEntry) => void;
  onCherryPick: (commit: CommitEntry) => void;
  onCheckoutRevision: (commit: CommitEntry) => void;
  onReset: (commit: CommitEntry) => void;
  onRevert: (commit: CommitEntry) => void;
  onUndoCommit: (commit: CommitEntry) => void;
  onNewBranch: (commit: CommitEntry) => void;
  onNewTag: (commit: CommitEntry) => void;
  onGoToChild: (commit: CommitEntry) => void;
  onGoToParent: (commit: CommitEntry) => void;
}

export interface CommitContextMenuContext {
  commit: CommitEntry;
  /** 当前 HEAD 的完整 hash；null = 未出生分支 / 读取失败 */
  headHash: string | null;
  /** 当前已加载列表（父/子导航可达性判据） */
  commits: CommitEntry[];
  actions: CommitContextMenuActions;
}

export function findChildCommit(
  commit: CommitEntry,
  commits: CommitEntry[],
): CommitEntry | null;

export function buildCommitContextMenuItems(
  ctx: CommitContextMenuContext,
): ContextMenuItem[];
```

判据（全部在 builder 内派生，单测直接断言）：

| 项 | 启用条件 |
| --- | --- |
| Copy Revision Number / Add to Agent Context / Cherry-Pick / Checkout Revision / Reset / New Branch / New Tag | 恒启用 |
| Revert Commit | `commit.parents.length <= 1`（merge commit 禁用） |
| Undo Commit... | `headHash !== null && commit.hash === headHash && commit.parents.length > 0` |
| Go to Parent Commit | `commit.parents.length > 0` 且 `commits.some(c => c.hash === commit.parents[0])` |
| Go to Child Commit | `findChildCommit(commit, commits) !== null` |
| P1/P2 占位项（10 项） | 恒禁用（`{ label, disabled: true }`，无 `action`） |

菜单顺序/分组严格按 `prd.md` R2 的 7 组（含分隔线）；禁用项用类型保证不带 `action`。

`findChildCommit`：`commits.find(c => c.parents.includes(commit.hash)) ?? null`（列表新→旧，取最新子提交）。

### 2.3 动作 hook 契约

```ts
// hooks/useCommitContextMenu.ts
export interface UseCommitContextMenuOptions {
  commands: ProjectCommands;
  /** 当前工作区地址（Add to Agent Context 投递用） */
  workspace: WorkspaceSession;
  commits: CommitEntry[];
  /** 写后刷新（底部面板：query + refTree；History：git info + log） */
  onRefresh: () => void | Promise<void>;
  /** 父/子导航：选中目标提交（列表滚动由列表自身对 selectedHash 的既有 effect 完成） */
  onSelectCommit: (hash: string) => void;
}

export interface CommitMenuAnchor {
  commit: CommitEntry;
  position: { x: number; y: number };
}

export type CommitActionDialogState =
  | { kind: 'new-branch'; commit: CommitEntry }
  | { kind: 'new-tag'; commit: CommitEntry }
  | { kind: 'reset'; commit: CommitEntry };

export interface CommitContextMenuController {
  menu: CommitMenuAnchor | null;
  items: ContextMenuItem[]; // menu === null 时为 []
  openMenu: (commit: CommitEntry, position: { x: number; y: number }) => void;
  closeMenu: () => void;
  dialog: CommitActionDialogState | null;
  closeDialog: () => void;
  submitNewBranch: (name: string) => Promise<boolean>;
  submitNewTag: (name: string, message: string) => Promise<boolean>;
  submitReset: (mode: ResetMode) => Promise<boolean>;
}
```

内部实现要点：

- `useHeadHash(commands, commits)`：`commands.getHeadHash()`，依赖 `[commands, commits, tick]`；返回 `{ headHash, refresh }`。
  列表重载（手动刷新 / 写后刷新 / 切工作区）会触发重读；`runWrite` 成功后也显式 `refresh()`。
- `runWrite(action)`：
  ```ts
  try {
    await action();
    await onRefresh();
    refreshHeadHash();
    return true;
  } catch (err) {
    notify(String(err), 'error');
    return false;
  }
  ```
- 动作映射：
  - Copy Revision Number → `useCopyToClipboard()(commit.hash, 'commit hash')`
  - Add to Agent Context → `insertToSessionAgent(workspace, formatCommitForAgent(commit))`：
    - `ok` → `notify('Added commit <short_hash> to agent input', 'info')`
    - 否则 `void copyToClipboard(text, 'commit context').then(ok => ok && notify('Copied commit context to clipboard', 'info'))`
  - Cherry-Pick → `runWrite(() => commands.cherryPick(commit.hash))`
  - Checkout Revision → `runWrite(() => commands.checkoutDetached(commit.hash))`
  - Revert → `runWrite(() => commands.revert(commit.hash))`
  - Undo Commit → `runWrite(() => commands.undoCommit())`
  - Reset / New Branch / New Tag → `setDialog(...)`（关闭菜单后弹出对话框）
  - Go to Parent / Child → `onSelectCommit(target.hash)`
- 对话框提交：成功 `setDialog(null)` 并返回 `true`；失败通知并保持打开、返回 `false`。
- `formatCommitForAgent(commit)`：
  ```ts
  `Commit: ${commit.hash}\n${commit.message}`
  ```

### 2.4 Host 组件

`CommitContextMenuHost.tsx`：接收 `CommitContextMenuController`（或展开 props），渲染：

- `menu ? <ContextMenu items={items} position={menu.position} onClose={closeMenu} /> : null`
- `<CommitActionDialogs dialog={dialog} onClose={closeDialog} onSubmitNewBranch={submitNewBranch} onSubmitNewTag={submitNewTag} onSubmitReset={submitReset} />`

`CommitActionDialogs.tsx`：

- **New Branch**：`Input` 分支名（必填 trim），Cancel / Create Branch；提交中禁用按钮；`await submitNewBranch(name)`。
- **New Tag**：`Input` 标签名（必填）+ `Input`/textarea 说明（可空）；Cancel / Create Tag；`await submitNewTag(name, message)`。
- **Reset**：`Radio`（`name="reset-mode"`，复用 `@/ui/Radio`）三选一：
  - `soft` — "Move HEAD only. Changes stay staged in the index."
  - `mixed` — "Move HEAD and reset the index. Changes stay in the working tree."（默认）
  - `hard` — "Discard all changes after this commit (index and working tree)."（危险，确认按钮 `variant="destructive"`）
  - Cancel / Reset；提交中禁用；`await submitReset(mode)`。
- 各对话框本地 `busy` state；失败时保持打开（hook 已 `notify` 错误）。

### 2.5 两处列表接线

**底部 Git 日志面板**：

- `components/log-page/CommitRow.tsx`：新增 prop `onContextMenu?: (position: { x: number; y: number }, commit: CommitEntry) => void`；
  `onContextMenu` 事件里 `e.preventDefault(); e.stopPropagation();`，`if (!isSelected) onSelect(commit.hash)`，
  再调用 `onContextMenu({ x: e.clientX, y: e.clientY }, commit)`。
- `components/log-page/CommitRowsList.tsx`：新增 prop `onCommitContextMenu`，透传给 `CommitRow`。
- `hooks/log-page/useGitLogPanelData.ts`：装配
  ```ts
  const commitMenu = useCommitContextMenu({
    commands,
    workspace: WorkspaceSession.of(projectId, checkoutPath),
    commits: query.commits,
    onRefresh: handleRefresh,
    onSelectCommit: handleSelectCommit,
  });
  ```
  返回 `commitMenu`；`GitLogPanel.tsx` 把 `onCommitContextMenu={commitMenu.openMenu}` 传给 `CommitRowsList`，并在面板根渲染 `<CommitContextMenuHost {...commitMenu} />`。

**Git Control History tab**：

- `components/gitlog/CommitListItem.tsx`：同款 `onContextMenu` prop；右键时若 `!isSelected` 才调 `onSelectCommit`（避免已选中行被 toggle 折叠）；右键本身不切换展开态。
- `components/gitlog/CommitList.tsx`：新增 prop `onCommitContextMenu`，透传给 `CommitListItem`。
- `components/gitlog/GitLogPanel.tsx`：新增 props `commands: ProjectCommands`、`workspace: WorkspaceSession`；内部调用
  `useCommitContextMenu({ commands, workspace, commits, onRefresh, onSelectCommit })`，渲染 `<CommitContextMenuHost {...commitMenu} />`，把 `onCommitContextMenu={commitMenu.openMenu}` 传给 `CommitList`。
- `components/GitControlPanel.tsx`：传 `commands` + `workspace={WorkspaceSession.of(project.id, activeCheckoutPath ?? null)}` 给 `GitLogPanel`；
  `onRefresh` 改传 `handleRefreshAll`（写后刷新 git info + log；工具栏刷新同步刷新 git info，行为更一致）。
- 删除 `CommitRowMenu.tsx` / `useCommitMenu.ts` 及其旧测试。

滚动可见性：两处列表已有 `selectedHash` 变化时滚动到对应行的 effect（`CommitRowsList` 与 `useVirtualScroll`），
父/子导航只需 `onSelectCommit(target.hash)`，无需新增滚动 API。

---

## 3. 后端契约

### 3.1 类型

`src-tauri/src/common/types.rs`（经 `project/types.rs` re-export）：

```rust
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ResetMode {
    Soft,
    Mixed,
    Hard,
}
```

前端 `src/shared/types/git.ts`：`export type ResetMode = 'soft' | 'mixed' | 'hard';`（`features/git/types.ts` re-export）。

### 3.2 Operations（`src-tauri/src/common/git/operations/`）

`support.rs`：

- 把 `log_query.rs` 的 `normalize_commit_hash` 提升为 `pub(crate) fn normalize_commit_hash(input: &str) -> Result<String>`
  （现有判据：拒控制字符、空串、`-` 前缀、空白字符）；`log_query.rs` 改引用它（行为不变，既有测试保持绿）。
- `pub(crate) async fn resolve_head_hash(transport, work_dir) -> Result<Option<String>>`：
  `rev-parse --verify --quiet HEAD`；成功 → `Some(trim)`；`GitExecError.exit_code == 1` → `Ok(None)`；其它错误传播。
  `has_head` 可改为 `Ok(resolve_head_hash(...).await?.is_some())`（DRY）。

`commit.rs`：

| 函数 | 实现 |
| --- | --- |
| `reset_to_commit(transport, work_dir, commit_hash, mode)` | 校验 hash → `git reset --soft\|--mixed\|--hard <hash>` → `invalidate_caches` |
| `undo_commit(transport, work_dir)` | `git reset --soft HEAD~1` → `invalidate_caches` |
| `create_tag(transport, work_dir, name, message, target: Option<&str>)` | 校验 `target`（Some 时）→ `git tag -a <name> -m <message> [<target>]` → `invalidate_caches` |
| `get_head_hash(transport, work_dir) -> Result<Option<String>>` | 复用 `resolve_head_hash` |

`branch.rs` 的 `checkout_detached` 与 `commit.rs` 的 `cherry_pick` / `revert` 同步改用 `normalize_commit_hash`（同一份前端入参校验，不改变合法输入行为）。

### 3.3 命令层（`src-tauri/src/git/commands/commit.rs`）

- `reset_to_commit(workspace, commit_hash, mode: ResetMode)`：`resolve_workspace_target` → `operations::reset_to_commit` → `wait_status_fresh`。
- `undo_commit(workspace)`：同上，`operations::undo_commit` → `wait_status_fresh`。
- `create_tag(workspace, name, message, target: Option<String>)`：扩展签名，传 `target.as_deref()`。
- `get_head_hash(workspace) -> Option<String>`：读命令，无 `wait_status_fresh`。
- `lib.rs` `neeko_invoke_handler!` 注册 `reset_to_commit` / `undo_commit` / `get_head_hash`（`create_tag` 已注册）。

### 3.4 前端 API / 命令接线

- `features/git/api/gitApi.ts`：
  - `resetToCommit(workspace, commitHash, mode)` → `invoke('reset_to_commit', { workspace, commitHash, mode })`
  - `undoCommit(workspace)` → `invoke('undo_commit', { workspace })`
  - `getHeadHash(workspace)` → `invoke<string | null>('get_head_hash', { workspace })`
  - `createTag(workspace, name, message, target?)` → `invoke('create_tag', { workspace, name, message, target: target ?? null })`
  - `checkoutDetached` 已存在。
- `shared/types/project.ts` `ProjectCommands` 增补：
  - `checkoutDetached(commitHash: string): Promise<void>`
  - `resetToCommit(commitHash: string, mode: ResetMode): Promise<void>`
  - `undoCommit(): Promise<void>`
  - `getHeadHash(): Promise<string | null>`
  - `createTag(tagName: string, message?: string, target?: string): Promise<void>`
- `features/project/hooks/use-active-project/commandFactory.ts` 对应委托（`workspace` 捕获）。

---

## 4. 数据流

```
右键 CommitRow / CommitListItem
  → onContextMenu（preventDefault + 选中行 + 坐标）
  → useCommitContextMenu.openMenu(commit, position)
  → buildCommitContextMenuItems({ commit, headHash, commits, actions })
  → <ContextMenu items position onClose>

点击启用项
  ├─ Copy Revision Number → clipboard
  ├─ Add to Agent Context → insertToSessionAgent(workspace, text) → 成功 notify / 失败剪贴板 + notify
  ├─ Cherry-Pick / Checkout Revision / Revert / Undo Commit → runWrite(commands.xxx)
  ├─ Reset / New Branch / New Tag → setDialog(...) → 对话框 submit → runWrite(commands.xxx)
  └─ Go to Parent / Child → onSelectCommit(target.hash)
runWrite 成功 → onRefresh()（列表 + refTree/git info）+ useHeadHash.refresh()
runWrite 失败 → notify(String(err), 'error')
```

---

## 5. 边界与取舍

| 场景 | 处理 |
| --- | --- |
| 右键已选中的 History 行 | 不调用 `onSelectCommit`（避免 toggle 折叠）；菜单照常打开 |
| merge commit（多父） | Revert 禁用；Go to Parent 取 `parents[0]`；Undo Commit 允许（`reset --soft HEAD~1` 走第一父） |
| 根提交 | Undo Commit / Go to Parent 禁用 |
| detached HEAD | `get_head_hash` 返回当前 hash；`isHead` 仍成立；Reset / Undo 可用（操作 HEAD） |
| 未出生分支（无提交） | 列表为空，无右键目标；`get_head_hash` 返回 `null` |
| 父/子提交不在已加载列表（过滤/分页） | 对应项禁用（不猜测、不自动加载更多） |
| 写操作冲突（cherry-pick / revert） | 后端返回错误 → `notify(..., 'error')`；冲突态由既有 Changes/冲突面板处理 |
| Reset Hard | 对话框内危险样式 + 明确丢弃文案；`git reset --hard` 不删未跟踪文件（文案不夸大） |
| 对话框提交失败 | 保持打开，允许修改后重试；错误经 `notify` 提示 |
| `workspace` 与面板寻址 | 底部面板：`WorkspaceSession.of(projectId, checkoutPath)`；History：`WorkspaceSession.of(project.id, activeCheckoutPath ?? null)`（与 `commandFactory` 同源，不读全局） |
| 菜单数量多 | `ContextMenu` 自带 `max-height: calc(100vh - 8px)` + `overflow-y: auto` |
| 快捷键提示 | 本轮不实现键盘绑定，不显示虚假 shortcut 文案 |

---

## 6. 测试策略

### 前端（Vitest + RTL，组件级 mock `invoke` / hook 级注入 mock `ProjectCommands`）

- `commitContextMenuItems.test.ts`：顺序/分组（分隔线位置）、全部禁用判据（merge revert、HEAD-only undo、根提交、父/子不可达、P1/P2 恒禁用）、禁用项无 `action`。
- `formatCommitForAgent.test.ts`：格式断言（hash + 多行 message）。
- `useCommitContextMenu.test.ts`（`renderHook` + `act`）：
  - cherry-pick / revert / checkout / undo 成功 → 调用命令 + `onRefresh` + `getHeadHash` 重拉；
  - 写失败 → `notify(error, 'error')`、不调用 `onRefresh`；
  - add to agent context：成功 notify；`insertToSessionAgent` 返回 `ok: false` → 剪贴板兜底 + notify；
  - goToParent / goToChild → `onSelectCommit` 收到正确 hash；
  - 对话框提交成功关闭 / 失败保持并返回 false。
- `CommitActionDialogs.test.tsx`：New Branch 提交 trim 后名称；New Tag name+message；Reset 模式选择（默认 mixed、hard 危险按钮）。
- `CommitRow` / `CommitListItem` 右键测试：`preventDefault`、选中、坐标回调；已选中 History 行右键不 toggle。
- 面板级集成（`log-page/GitLogPanel` 或 `CommitRowsList` + `GitControlPanel`）：右键行出现 `context-menu`，点击 Copy / Cherry-Pick 触发对应调用；禁用项点击无效。
- 既有测试适配：`CommitList.test.tsx`（新 prop）、`GitLogPanel` 相关测试（新 props `commands`/`workspace`）、`commandFactory.test.ts`（新方法 invoke 载荷）。

### 后端（`cargo test`，真实临时仓库，夹具路径由 `tempdir()` 推导——红线 13）

- `reset_to_commit`：soft / mixed / hard 三态语义（HEAD 指向、index、工作树差异）。
- `undo_commit`：HEAD 回退一父，变更保留在 index（`--soft`）。
- `create_tag`：带 `target` 指向指定提交；不带 `target` 指向 HEAD。
- `get_head_hash`：有提交 → `Some(full hash)`；unborn → `None`。
- `normalize_commit_hash`：空串 / `-x` / 控制字符 / 空白 → Err；合法 hash / `HEAD~1` → Ok。

### 变异验证点

- builder 去掉 `isHead` 判据 → 非 HEAD 行 Undo 用例必须红；
- builder 去掉 merge 判据 → merge Revert 用例红；
- `reset_to_commit` 把 `--soft` 写成 `--hard`（或忽略 mode）→ 三态用例红；
- `create_tag` 忽略 `target` → target 用例红；
- `resolve_head_hash` 把 exit 1 当错误传播 → unborn 用例红；
- `runWrite` 去掉 catch / notify → 失败通知用例红。
