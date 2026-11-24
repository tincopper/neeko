# Design · 团队成员 worktree 隔离与关闭协商

## 1. 判据：从「路径前缀」换成「工作树归属」

### 1.1 为什么不能直接用 `WorkspaceRef::resolve`

它是「项目认不认这个 worktree」的既有唯一裁决点（`app_state.rs:392`），但它在 **app 层**，
要 `Project` 行 + `ExecTarget`；而 `workspace_cwd` 在**执行层**、同步、无依赖注入。把 app 层
拖进执行层会让「成员 cwd 怎么算」变成一件需要 AppState 的事 —— 而它同时被
`bootstrap::validate_config`（建队期，纯配置校验）复用。

所以判据换一种**自证式**形式：不查项目库，直接从**团队根**读出「这个仓库是谁」，再问候选路径
「你是不是它的工作树」。git 的 `.git` 文件本身就把归属写成了事实，判定只读两个文件，不需要注册表。

### 1.2 归属怎么读（`repo_gitdir`）

```
repo_gitdir(team_root):
  <team_root>/.git
    ├─ 是目录           ⇒ 就是仓库的 git dir（主 checkout）
    └─ 是文件（gitfile） ⇒ 首行 `gitdir: <X>`
                            X 相对时按 team_root 解析
                            canonicalize(X) = G
                            G 形如 <repo>/.git/worktrees/<name> ⇒ 仓库 git dir = <repo>/.git
                            否则 G 本身就是仓库 git dir
```

剥 `<repo>/.git/worktrees/<name>` 的最后两级是**唯一**的形态判断（worktree 的 gitdir 恒定两层深）。
团队根本身是 worktree 时，这条也成立 —— 于是「团队建在工作树里」的旧数据不被新判据误伤。

### 1.3 候选路径的判定（`workspace_cwd` 的 worktree 分支）

```
target = canonicalize(path)                       // 红线 8，绝对路径先判
git = target/.git
  ├─ 是目录           ⇒ canonicalize(git) == repo_gitdir(team_root)   ⇒ 接受（主 checkout）
  └─ 是文件           ⇒ canonicalize(gitdir) starts_with repo_gitdir/worktrees/ ⇒ 接受
否则 ⇒ 拒绝，文案点名「不是这个项目的工作树」
```

四条拒绝理由各自可读：

| 输入 | 文案要点 |
| --- | --- |
| 相对路径 | 会被按进程 cwd 解析，而那不是团队根 |
| 不存在 / 不可读 | `canonicalize` 的 I/O 错误（既有） |
| 有 `.git` 但属于别的仓库 | 「不是本团队仓库的工作树」，点名仓库 git dir |
| 没有 `.git` | 「不是 git 工作树」（普通目录不能当成员 cwd） |

### 1.4 信任边界往哪搬了

旧判据的信任根是 `team_root`（「不许跑出去」）；新判据的信任根是 **仓库身份**（「只能跑在同一个
仓库的树里」）。后者才是真正要防的东西：成员跑在同一个仓库的另一棵树上，仍是这个项目的产物与
分支；跑到别的项目里才会把产物落到无人认领的地方。

`workspace_cwd` 的文档要一起改 —— 那段「两个调用方，一份判据」的结构不变，变的是判据内容。

## 2. 关闭：不删，逐条点名

`close_notes` 今天已经把每个成员/任务的工作树写成 `worktree kept for manual review: <path>`
（`execution.rs:823`）。**维持现状**并补测：删除需要「这棵树是团队建的」这个事实，今天没有列
可查；猜着删等于把用户自己 `git worktree add` 出来的树一起删掉。R3.7 的意图（不静默删除）由
「一律保留 + 逐条点名」满足。

## 3. 边界与顺序

- `workspace_cwd` 仍是**唯一**判据（`plan_member_spawn` 的 cwd + `validate_config`），不新增第二份。
- 拒绝发生在**写库之前**：`team_spawn` 的准入在 `add_member` 之前（既有顺序），`start_team_session`
  的默认 workspace 校验在建队写入之前（既有顺序）。本改动只换判据内容，不改顺序。
- 读 `.git` 是 `std::fs` ⇒ 调用方必须在阻塞池里（既有契约，函数文档已写）。

## 4. 测试策略

纯函数 + 临时目录造假 repos（红线 13：路径一律 `tempdir()` 推导）：

```
<tmp>/repo/.git/                    ← 目录 ⇒ 主 checkout
<tmp>/repo/.git/worktrees/wt-a/     ← 让 gitdir 形态成立
<tmp>/repo-wt-a/.git                ← 文件: "gitdir: <tmp>/repo/.git/worktrees/wt-a"
<tmp>/other/.git/worktrees/wt-b/ , <tmp>/other-wt-b/.git
<tmp>/plain/                        ← 无 .git
```

不跑真 `git`：判据只读 `.git` 两个形态，夹具成本低且不依赖 git 安装。