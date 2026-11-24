# Implement · 团队成员 worktree 隔离与关闭协商

> 判据与文案以 `design.md` 为准。TDD：先写/改测试（Red）→ 实现（Green）。

## 1. 判据（`agent/team/execution.rs`）

- [x] **Red** `workspace_cwd` 的新用例（临时目录造假 repos，见 design §4）：
  - 主 checkout 自身 ⇒ 接受
  - 同一仓库的 linked worktree ⇒ 接受（返回 `canonicalize` 后的路径）
  - 团队根本身是 linked worktree ⇒ 同仓库的姊妹 worktree 仍接受
  - 另一个仓库的 worktree ⇒ 拒绝（点名仓库 git dir）
  - 普通目录（无 `.git`）⇒ 拒绝（「不是 git 工作树」）
  - 相对路径 / 不存在 ⇒ 现有两条理由不变
- [x] **Green** `repo_gitdir(team_root)` + `worktree_belongs_to(target, repo_gitdir)` 两个私有函数；
      `workspace_cwd` 的 worktree 分支改调它们。文档同步（§「工作区 → 落地目录」的表 + 信任根说明）。

验收：`cargo test agent::team::execution`

## 2. 建队期默认 workspace（`agent/team/bootstrap.rs`）

- [x] **Red** 改写 `a_default_worktree_outside_the_team_root_is_refused`：从「在团队根之外」改成
      「不是本仓库的工作树」；新增正例（同仓库 worktree 作为默认 workspace 被接受）。
- [x] **Green** 只换断言与夹具，实现复用 §1（无代码改动）。

验收：`cargo test agent::team::bootstrap`

## 3. 关闭不删（钉住现状）

- [x] **Red** `plan_close` / `apply_effect(Close)` 侧补用例：成员 workspace 是 worktree 时，
      `notes` 里有一条 `worktree kept for manual review: <path>`，且**没有任何**删除调用
      （现有 `MemberExecutor::close` 只关 PTY）。
- [x] 若已存在同类用例 ⇒ 只补「路径来自成员 workspace」这一半。

验收：`cargo test agent::team::execution`

## 4. 收尾

- [x] `cargo clippy --all-targets -D warnings`
- [x] `pnpm check:quick`（收尾一次；本任务无前端改动，主要跑 rust 侧的 fmt/clippy）
- [x] spec：`.trellis/spec/backend/team-domain.md` 记下判据换向（路径前缀 → 工作树归属）与信任边界
- [x] `add_session` + 归档

## 回滚点

判据集中在 `workspace_cwd` 一个函数内：回滚 = 恢复该函数（连同两个私有辅助函数），
`bootstrap` 的用例随之回滚。不涉及数据迁移。