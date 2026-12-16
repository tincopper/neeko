# 实施计划：分支操作右键菜单

> 配套：`prd.md`（需求）、`design.md`（契约）。TDD：每项先写失败测试确认 Red，再实现转 Green。
> 收尾只跑一次 `pnpm check:quick`；开发中只跑单个测试文件观察红绿。
> 动 `src/**` 前读 `src/AGENTS.md`，动 `src-tauri/**` 前读 `src-tauri/AGENTS.md`（已在本任务规划期通读，实现前如需细节查 `.trellis/spec/`）。

## 后端（Rust）

- [x] B1. `common/git/operations/support.rs`：新增 `normalize_branch_ref(input) -> Result<String>`（拒空串/`-` 前缀/空白/控制字符）。先写单测：空串、`-x`、`a b`、控制字符 → Err；`feat/x`、`origin/main` → Ok。
- [x] B2. `common/git/operations/branch.rs`：新增 `merge_branch`（`git merge <ref>`）、`rebase_branch`（`git rebase <ref>`），均校验 ref + `invalidate_caches`。`operations/tests.rs` 加测：merge ff（HEAD 指向）、merge 冲突（Err + MERGE_HEAD）、rebase 重写父链（`merge-base --is-ancestor` 断言）。
- [x] B3. `common/git/operations/sync.rs`：新增 `push_branch` / `push_branch_with_credentials`——upstream 探测（`rev-parse --abbrev-ref <name>@{upstream}` 失败即无）决定 `-u`；有 upstream 推 `origin <name>`；错误复用 `classify_git_error` / `exec_with_credentials`。加测：本地 bare remote 推送新分支（ref 在 bare 侧存在）。
- [x] B4. `common/git/operations/mod.rs`：re-export 新函数（保持 mod.rs 极薄，红线 9）。
- [x] B5. `git/commands/branch.rs`：新增 `merge_branch(workspace, branch_ref)`、`rebase_branch(workspace, branch_ref)` 命令——调度后**无条件** `wait_status_fresh` 再上抛结果（冲突态收口）。
- [x] B6. `git/commands/sync.rs`：新增 `push_branch(workspace, branch_name, console_run_id)`、`push_branch_with_credentials(...)`，经 `begin_git_run` 单飞槽。
- [x] B7. `lib.rs`：`neeko_invoke_handler!` 注册四条新命令（紧邻 branch/sync 既有组）。
- [x] B8. 后端回归：`cargo test` 相关模块（operations branch/sync + commands 编译），clippy 干净。

## 前端 API 面

- [x] F1. `features/git/api/gitApi.ts`：新增 `mergeBranch` / `rebaseBranch`（invoke 名与参数按 design §3.4）、`pushBranch` / `pushBranchWithCredentials`。
- [x] F2. `shared/types/project.ts`：`ProjectCommands` 增补 `renameBranch`、`mergeBranch`、`rebaseBranch`、`pushBranch`、`pushBranchWithCredentials`；`deleteBranch` 签名扩 `(branchName, force?)`。
- [x] F3. `commandFactory.ts`：对应委托并测试 invoke 载荷（`commandFactory.test.ts` 扩展：新方法名+`branchRef` 参数、force 透传、workspace 捕获）。

## 前端菜单与编排

- [x] F4. `branchContextMenuItems.ts`：按 design §2 重写 builder（截图标签/分组、完整禁用矩阵、`BranchMenuActions` ctx）。先扩 `branchContextMenuItems.test.ts` 全表转红，再改实现转绿。
- [x] F5. `hooks/useBranchMenuActions.ts`（新）+ 其测试（design §3.1）：`runWrite`、delete 三态、`commands=null` 返回 null、worktree 直调 `createWorktree`。
- [x] F6. `components/BranchActionDialogs.tsx`（新）+ 测试：四对话框、delete 两阶段、busy/trim/回车。
- [x] F7. `BranchSwitcherPanel.tsx`：新增可选 props（`menuActions`/`handlers`），组装动作项（对话框类回调开本地 dialog 状态），渲染 `BranchActionDialogs`；无新 prop 时行为与现状一致（仅 Checkout/Copy 可用）。
- [x] F8. 宿主接线：
  - `BranchInfo` 新增可选透传 props（原样转面板）。
  - `GitCommitPanel`：实例化 `useBranchMenuActions`（commands/project.id/刷新/handlePull/handlePushBranch），组装后传入；
  - `useGitActions`：新增 `handlePushBranch`，`CredentialDialogState` 加 `branchName?: string` 并分流 `pushBranchWithCredentials`；补 `useGitActions.test.ts` 用例（非当前分支 push、凭据重试保留分支）。
  - `BranchStatusBarWidget` / `BranchItem`：实例化 hook（commands/refreshGitInfo，不注入 push/pull），透传至面板；补 `BranchStatusBarWidget.test.tsx` 的禁用断言（Pull/Push 禁用）。
- [x] F9. `BranchSwitcherPanel.test.tsx` 扩展：右键全表渲染、点击 merge/setDialog 类动作、缺席 `menuActions` 的降级。

## 收尾验证

- [x] V1. 单测全绿：`vitest related`（前端改动文件）+ `cargo test`（git operations/commands 相关）。
- [x] V2. `pnpm check:quick` 只跑一次确认全绿（含 eslint/tsc/clippy/护栏）。
- [x] V3. 手动冒烟（用户在真实应用确认：分支菜单功能与弹出位置无问题）：本地仓库右键各分支验证矩阵——current/local/remote 三行、merge 冲突态、delete 未合并两阶段、push 非当前分支到本地 bare。
- [x] V4. 同步 spec：如 discover 到与 design 不符的既有契约（§10 快照收口、§12 workspace 身份），回写 `.trellis/spec/backend/git-domain.md` 相关条目或在 PR 说明中记录。

## 风险与回滚点

- **B5 无条件 wait_status_fresh**：若命令层测试基建不支持断言快照时序，以 operations 冲突态用例 + 审查兜底（design 测试策略已注明）。
- **push_branch upstream 探测**：`rev-parse <name>@{upstream}` 对无 upstream 分支非零退出是预期路径，勿误判为错误上抛。
- **F8 宿主接线面最大**：GitCommitPanel/BranchInfo/BranchStatusBarWidget/BranchItem 四处透传，逐个宿主独立验证（面板测试 mock handlers 先行，宿主集成测试后补），任一宿主接线失败不影响另一宿主。
- **remotes 固定 origin**：多 remote 仓库 push_branch 推 origin 为已知限制，与既有 set-upstream 行为一致，不在本期扩展。
- 回滚：四条新命令与菜单项均为增量；任一部分可单独摘除（builder 禁用即下线），无数据迁移。

## 增补：Git Log ref 树分支行（G 组，用户 2026-12-16 扩范围）

- [x] G1. `log-page/refTreeUtils.ts`：新增 `branchRefFromRefEntry(entry): GitBranchRef | null`（local 直映射 / remote 首 `/` 切分 / tag→null / 无 `/`→null）+ 单测。
- [x] G2. `log-page/RefTreeParts.tsx`：`TreeContext` 增可选 `onBranchContextMenu`；`RefRow` 增右键处理（preventDefault、不调 onSelectRef、仅非 tag 行）；folders/HEAD 不挂。
- [x] G3. `components/BranchContextMenuHost.tsx`（新）+ `hooks/useBranchContextMenu.ts`（新）：控制器组合 `useBranchMenuActions`（不注入 push/pull）+ checkout 直调 + notify 失败；items 经 builder + `buildEffectiveBranchMenuActions` 组装。+ 控制器单测（开菜单/items/checkout 成功刷新与失败 notify/dialog 开关）。
- [x] G4. `GitLogRefSidebar.tsx`：新增可选 prop `onBranchContextMenu`，ctx 内转换 entry→GitBranchRef（null 不开）。
- [x] G5. `useGitLogPanelData.ts` 装配控制器并导出 `branchMenu`；`log-page/GitLogPanel.tsx` 传 prop + 渲染 Host。
- [x] G6. 测试：`RefTreeParts`/`GitLogRefSidebar` 右键用例（分支行回调+过滤不变、tag 行无回调）；既有 log-panel 测试不回归。
- [x] G7. 收尾： targeted vitest 单文件绿后由 check 阶段跑一次 `pnpm check:quick`。

## 增补：菜单定位改为贴光标向下展开（P 组，用户 2026-12-16 定位反馈）

现象：靠下右键时菜单翻到光标上方（底边贴光标、向上展开，盖住上方行且光标停在菜单底边），观感不跟随鼠标。期望：菜单尽量贴着光标向下展开，放不下才整块上移夹紧到视口底边（对齐用户截图的 VSCode 风格分支菜单）。

- [x] P1. `shared/utils/contextMenuPosition.ts`：删除「底部放不下 ⇒ 翻到光标上方（y - height）」分支；改为 top = clamp(anchor.y, margin, max(margin, vh - height - margin))——优先向下、仅底部溢出量上移；菜单高于视口时 top=margin，溢出由既有 max-height + 滚动兜。同步更新函数 doc 注释。
- [x] P2. `shared/utils/__tests__/contextMenuPosition.test.ts`：更新翻转用例为夹紧用例（底部溢出 → top = vh-height-margin；光标仍在菜单纵向范围内）；补超高菜单用例；其余用例保持。
- [x] P3. 全仓回归：grep 所有 ContextMenu 消费方测试中与翻转位置相关的断言并同步（commit 菜单、file 菜单等）；无其他行为变更（横向夹紧、margin、估算回退不动）。
- [x] P4. 收尾由 check 阶段跑一次 `pnpm check:quick`。
