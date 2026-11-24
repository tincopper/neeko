# PRD · 团队成员 worktree 隔离与关闭协商

> 父任务：`10-30-multi-agent-orchestration`（P4 是它的最后一道验收门 AC6）。
> 相关要求：prd R3.6 / R3.7、AC6。

## Goal

让「成员跑在自己的 worktree 里」真的可行 —— 今天它被一道**过宽**的路径判据挡住：成员
`Workspace::Worktree` 的路径必须落在**团队根之下**，而 Neeko 的 worktree 在
`~/.neeko/worktrees/<name>`（项目目录之外），于是成员一旦指定 worktree 必被 `InvalidInput` 拒。

把判据从「在团队根里」换成「**是这个项目的工作树**」，把 AC6 从「没做过」变成「可执行且有测试」。

## 现状（可指到文件）

| # | 事实 | 位置 |
| --- | --- | --- |
| 1 | `Workspace::Worktree` 的 cwd 判据 = 绝对路径 + `canonicalize` + `starts_with(team_root)` | `agent/team/execution.rs::workspace_cwd` |
| 2 | 同一判据也被建队期的默认 workspace 校验复用 | `agent/team/bootstrap.rs::validate_config` |
| 3 | `team_spawn` 的 `workspace` 已经接受 `{kind:"worktree", path}`（线协议层没有拦） | `agent/team/mcp/schema.rs` / `dispatch::spawn_workspace` |
| 4 | `task_create` 的 `workspace` 只是 `shared`/`read_only` 字符串 —— 隔离来自**成员**，不是任务 | `dispatch::workspace_arg` |
| 5 | 关闭团队时**从不删除**任何 worktree，逐个写 `worktree kept for manual review: <path>` | `execution.rs::close_notes` |
| 6 | `WorkspaceRef::resolve` 是「项目认不认这个工作树」的既有唯一裁决点（但它在 app 层，执行层拿不到） | `app_state.rs` / `common/git` |

## Requirements

- **R1 判据换向**：`Workspace::Worktree` 接受当且仅当它是**同一个 git 仓库的已登记工作树**：
  候选路径的 `.git`（文件）指向 `<repo gitdir>/worktrees/<name>`，而 `<repo gitdir>` 由团队根
  自己的 `.git` 推出（团队根可以是主 checkout，也可以是它自己的工作树）。主 checkout 自身
  （`.git` 是目录）也接受 —— 那就是团队根等价的目录。
- **R2 拒绝要可读**：不是工作树 / 不是同一个仓库 / 不存在 / 相对路径 —— 四种理由分别可读，
  且**在写库之前**拒绝（不留「有成员行、没有进程」的孤儿）。
- **R3 关闭不删**：维持并钉住今天的保守行为（worktree 一律保留并逐条点名）。计划里的
  「无改动就删」**不做**：没有归属列时删别人的工作树是不可逆的破坏，而「不静默删除」本来就满足
  R3.7 的意图。以「删除需要一个归属列（v24）+ 独立任务」记入 prd 的下一轮。
- **R4 任务侧不变**：`task_create(workspace=…)` 仍只接受 `shared`/`read_only`。隔离由
  `team_spawn` 的成员 workspace 表达（design 已写「工作区 = 成员的 cwd」）。

## Acceptance Criteria

- [x] AC1 单测：主 checkout / 同一仓库的 linked worktree ⇒ 接受，且返回 `canonicalize` 后的路径
- [x] AC2 单测：另一个仓库的 worktree / 非工作树目录 / 不存在 / 相对路径 ⇒ 四种可读拒绝
- [x] AC3 建队期默认 workspace 复用同一判据（`validate_config` 用例改断言新理由 + 新增正例）
- [x] AC4 关闭团队：把「worktree 不被删 + 逐条点名」钉成用例（若已存在则补缺失的一半）
- [x] AC5 `cargo test agent::team` 绿；`cargo clippy --all-targets -D warnings` 无新增告警
- [x] AC6 spec 同步（`agent-team` 域文档记下这条判据换向与它的理由）

## Non-goals

- ❌ 自动 `git worktree add`（任务/成员不负责建树；用户经 git UI 建）
- ❌ 删除 worktree（见 R3）
- ❌ 跨项目 / 跨机器成员的路径