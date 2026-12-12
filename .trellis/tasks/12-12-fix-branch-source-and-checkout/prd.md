# 修复本地与远程分支展示及 checkout 语义

## Goal

修复分支选择器把本地分支误归类为 Remote、把非 origin 远程分支错误标成 `Remote (origin)`，以及点击远程分支后可能进入 detached HEAD 的问题。

用户看到的分组必须来自 Git ref 的真实来源；用户选择远程分支时，应得到同名的本地分支并建立 tracking 关系。

## First-principles invariants

- `refs/heads/<name>` 表示本地分支；`refs/remotes/<remote>/<name>` 表示远程跟踪分支。
- `/` 是分支名的合法组成部分，不能用来判断分支来源。
- 分支的展示标签、收藏身份和 checkout 目标必须保留同一份来源信息，不能由展示字符串反推。
- 选择本地分支与选择远程分支是两个不同的用户操作：前者切换已有 local ref，后者创建 local tracking branch。
- worktree 占用判定只作用于本地分支；远程跟踪分支不是当前工作树可直接 checkout 的 local ref。

## Confirmed facts

- 后端 `GitBranchInfo` / `GitInfo` 当前都以 `branches: Vec<String>` 返回本地与远程分支的混合列表，且 `merge_branch_lists` 会把远程分支作为带 remote 前缀的字符串追加。
- 前端 `BranchSwitcherPanel` 与旧的 `BranchDropdownContent` 都使用 `branchName.includes('/')` 判断 Remote，因此合法本地分支如 `feature/login` 会被误分组。
- `BranchSwitcherPanel` 的 Remote 标题固定为 `Remote (origin)`，无法表达 `upstream` 等真实 remote。
- `checkout_branch` 当前只接收一个字符串并执行 `git checkout <branch>`；远程行传入 `origin/feature/x` 时没有表达“创建本地 tracking branch”的意图。
- Local 与 WSL/SSH 的分支读取路径都经过 `common/git/parsers/layout` 或其共享的分支合并逻辑，适合在后端建立统一结构化 ref 解析出口。
- 新建 worktree 的输入建议列表只需要本地分支；现有 `GitDialog` 消费的是混合 `branches` 字符串列表。
- `BranchDropdownContent` 当前没有生产消费点，但仍保留错误的 slash 启发式实现并从 shared barrel 导出。

## Requirements

- **R1 结构化分支契约**：`GitInfo.branches` 与 `GitBranchInfo.branches` 改为结构化分支 ref 列表，至少区分 `local(name)` 与 `remote(remote, name)`；Local、WSL、SSH 返回同一 JSON 形状。
- **R2 来源驱动分组**：分支选择器只能依据结构化 `kind` 分组；本地 `feature/login` 必须显示在 Local；Remote 标题必须使用真实 remote 名称。
- **R3 远程 checkout 语义**：点击 Remote 分支必须创建同名本地分支并建立 tracking 关系，等价于 `git checkout --track -b <name> <remote>/<name>`；不得进入 detached HEAD。
- **R4 显式操作目标**：前端到 Rust 的 checkout API 传递结构化分支目标，不把显示字符串当作操作指令；本地和远程目标在类型层可区分。
- **R5 worktree 过滤边界**：被 linked worktree 占用的本地分支继续过滤；远程分支不因名称或 slash 被错误过滤。新建 worktree 的建议列表只包含 local 分支名。
- **R6 身份一致**：收藏、当前分支判定、ahead/behind 显示、React key 和右键菜单都消费同一个结构化分支身份；不得重新用字符串形状猜来源。既有收藏字符串在迁移后不能无故全部失效。
- **R7 行为保持**：现有本地分支 checkout、分支创建、worktree 创建、fetch/pull/push、项目恢复和三种 transport 的其他 Git 语义保持不变。
- **R8 回归覆盖**：覆盖本地嵌套分支名、多个 remote、remote `HEAD` symbolic ref、远程 tracking checkout、worktree 过滤和前端真实分组/点击 payload。

## Acceptance Criteria

- [x] AC1 后端结构化分支 ref 在 Local 与 WSL/SSH 两条读取路径上字段一致；本地 `feature/login` 的 JSON kind 为 `local`。
- [x] AC2 Remote ref 的 remote 与 branch name 分离；`origin/feature/login` 和 `upstream/release/v2` 能正确展示在各自分组；所有 remote 的 `*/HEAD` symbolic ref 被过滤。
- [x] AC3 分支选择器不再出现 `includes('/')` 来源判定；本地嵌套分支进入 Local，Remote 分组标题不再硬编码 origin。
- [x] AC4 点击 local 分支发送 local checkout；点击 remote 分支发送结构化 remote target，并在 Rust 侧创建 local tracking branch。
- [x] AC5 remote checkout 目标名含 `/` 时保持完整；本地同名分支已存在或目标不可用时明确失败，不静默进入 detached HEAD。
- [x] AC6 worktree 占用过滤只移除被占用的 local ref；新建 worktree 建议不包含 remote ref。
- [x] AC7 收藏、当前态、ahead/behind、右键菜单和列表 key 使用结构化身份；旧格式收藏至少按当前分支目录可兼容读取，并在写入时收敛为新 key。
- [x] AC8 相关 Rust 与 Vitest 回归通过；`pnpm check:quick` 通过。

## Constraints

- 不新增依赖，不改变 Git 命令执行统一入口；Rust 仍通过 `GitTransport` / common executor 执行 argv。
- 命令层保持薄：只接收/反序列化结构化 checkout target 并调度 operations。
- 不把 remote 名称写死为 `origin`；不从 branch name 的 `/` 推断来源。
- 不把远程分支的读取事实与 UI 去重规则混为一个字符串清单。
- 不改变已存在的非 checkout Git 写操作。

## Out of scope

- fetch/pull/push 的 upstream 选择与凭据流程。
- 分支删除、重命名、merge、rebase 菜单能力的新增实现。
- 远程分支自动 fetch；只处理当前 Git ref 数据库中已经存在的 remote-tracking ref。
- Git 历史范围或 commit ref 展示。

## Technical notes

建议使用 serde tagged union：

```text
{ "kind": "local", "name": "feature/login" }
{ "kind": "remote", "remote": "origin", "name": "feature/login" }
```

远程分支的完整显示名由 `remote/name` 派生，不能作为唯一身份或 checkout 命令参数。用户已确认采用远程分支自动创建本地 tracking branch 的行为。
