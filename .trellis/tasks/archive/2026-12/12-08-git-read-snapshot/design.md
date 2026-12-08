# Design — git 读路径：一次调用一份快照

## 1. 第一性原理

**一次读取应该回答一个问题。** 现在的问题是：快照由 N 条命令拼成，而 N 条命令
跨越了 N 个时刻。

拆开看，「打开一个项目」到底问了 git 什么？

| 问题 | 谁在问 | 现在怎么答 |
|---|---|---|
| 工作区有哪些变更？ | 侧栏变更列表 | `status --porcelain` |
| 当前在哪个分支？ | 分支徽标 | `rev-parse --abbrev-ref HEAD` |
| 领先/落后上游多少？ | 徽标 +A/-B | `rev-list --left-right --count` |
| 这个目录是仓库吗？ | 每个链路的前置判定 | `is_git_repo` |
| 有哪些分支？ | 分支切换面板 | `branch` + `branch -r` |
| 有哪些 worktree？ | 侧栏工作树行 | `worktree list` |
| 远端是哪个平台？ | PR 面板 | `remote get-url` |

前四个是**同一个问题**的不同侧面：「这个单元现在是什么状态」。git 把它们设计成了
一条命令 `status --porcelain=v2 --branch` 的输出 —— 因为 git 自己也认为它们是同一份
状态，必须在同一次读取里保持一致。

后三个是**另一类问题**：「这个仓库的静态结构是什么」。分支清单、worktree 清单、
remote url 变化频率远低于工作区状态，且彼此独立 —— 它们可以合并成一次往返，
但不需要与 status 合并。

⇒ **两条快照边界**：`WorkStatus`（高频、必须一致）与 `RepoLayout`（低频、结构）。
这不是为了少写代码，是因为这两类数据的**一致性要求不同**。

## 2. 现状的三类重复

### 2.1 调用侧重复：同一个问题问多遍

```
get_git_info        → is_git_repo, rev-parse, branch, branch -r, worktree list, remote get-url   6 条
status_porcelain    → is_git_repo, status, rev-parse                                             3 条
get_ahead_behind    → is_git_repo, rev-list                                                      2 条
```

`is_git_repo` 被问了 **3 次**，`rev-parse HEAD` 被问了 **2 次**，而且分散在三个函数里 ——
每个函数都假设「我需要的那个维度别人没读过」。这是**碎片化读取**的必然结果：
没有人拥有完整快照，所以每个人都要自己补前置条件。

### 2.2 实现侧重复：同一套逻辑写多遍

| 重复点 | 份数 | 差异 |
|---|---|---|
| `rev-parse --abbrev-ref HEAD` + detached 归一 | 6 | **归一规则各不相同**（见下表） |
| 分支清单（local + remote 去重） | 2 | 逐字重复（shell / git2） |
| worktree 清单 | 2 | shell 1 条命令；git2 **每个 worktree 再跑 2 条 `rev-parse`** |
| porcelain 解析 | 3 | v1 文本 / v1 `-z` / collapsed_probe |

detached 归一的三种不同结果（**同一个事实，三种字符串**）：

| 位置 | detached 时的 `current_branch` |
|---|---|
| `info.rs` | `"HEAD (detached)"` |
| `files.rs` | `"HEAD"` |
| `sync.rs` ×3 | 原样透传（即 `"HEAD"`） |
| `local/worktree.rs` | `"HEAD"` |

前端的 `useGitStatusEventsSync` 用 `snap.branch !== prevBranch` 判「分支变了要刷新分支清单」，
`BranchSwitcherPanel` 用 `name === currentBranch` 判「哪个是当前分支」。三种字符串里
只有 `files.rs` 的那份（`"HEAD"`）进了 status 快照 —— 也就是说**现状是能工作的**，
但它依赖「某个调用点恰好用了哪种归一」这种偶然。这是 R4 要消灭的东西。

### 2.3 数据侧重复：已经有的数据重新问一遍

`local/worktree.rs` 对每个 worktree 跑 `rev-parse --abbrev-ref HEAD` + `rev-parse HEAD`，
而 `git worktree list --porcelain` 的输出**已经包含**这两个值：

```
worktree /private/tmp/wt2
HEAD cab319a46654a7c0c9fe09a9926a512874c188bd     ← head
branch refs/heads/feat                            ← branch（detached 时是 `detached` 行）
```

N 个 worktree = 1 + 2N 条命令。这是最纯粹的重复：**把已知数据重新计算一遍**。

## 3. 方案：两条快照边界 + 一个解析入口

### 3.1 `WorkStatus` —— 一次调用一份一致快照

```rust
// common/git/parsers/status_v2.rs
pub struct WorkStatus {
    pub entries: Vec<FileChange>,
    pub branch: String,      // 已归一（detached / unborn 规则在此单点决定）
    pub ahead: u32,
    pub behind: u32,
}

/// `git status --porcelain=v2 -z --branch` 的唯一解析入口。
/// 空输入 / 非仓库输出 ⇒ None（由调用方翻译成各自语义）。
pub fn parse_work_status_v2(output: &[u8]) -> Option<WorkStatus>;
```

调用点：

| 位置 | 改动 |
|---|---|
| `status_worker::worker` | `git_status_porcelain` + `get_current_branch` + `ahead_behind` **三条命令 → 一条** |
| `operations::files::status_porcelain` | 三条命令 → 一条；`is_git_repo` 前置删除 |
| `operations::log::get_ahead_behind` | 保留（它的调用方只要 ahead/behind，且不在 status 链路）；但解析改走同一入口 |

### 3.2 `RepoLayout` —— 一次往返一份结构

```rust
// common/git/parsers/layout.rs
pub struct RepoLayout {
    pub current_branch: String,
    pub branches: Vec<String>,       // local + remote 去重后的清单（规则单点）
    pub worktrees: Vec<Worktree>,    // 已剔除主工作树
    pub provider: GitProvider,
}
```

实现方式：**一条脚本，`\x1e`（RS）分隔块**。

```sh
cd '<work_dir>' || exit 128
git for-each-ref --format='%(HEAD)|%(refname)' refs/heads refs/remotes; printf '\x1e'
git worktree list --porcelain;                                            printf '\x1e'
git remote get-url origin 2>/dev/null
```

为什么用 `\x1e` 而不是换行分隔：分支名可以合法地含空格（`git branch 'a b'`），
路径可以含换行（POSIX 允许）。`\x1e`（Record Separator）是 ASCII 控制字符，
git 的 refname 规则（`git-check-ref-format`）**禁止**控制字符，路径则几乎不可能含它
—— 即使含，也只在 `worktree list` 块内部，不影响块边界。这与 `git-domain.md` §8
「能用 `-z` 就用 `-z`，不要在调用点撒转义」是同一个原则：**用不可能出现在数据里的分隔符**。

`for-each-ref --format='%(HEAD)|%(refname)'` 一条命令同时给出：

- 当前分支（`*` 前缀）—— 替代 `rev-parse --abbrev-ref HEAD`；
- 本地分支（`refs/heads/*`）—— 替代 `git branch`；
- 远程分支（`refs/remotes/*`）—— 替代 `git branch -r`。

去重规则（`origin/x` → `x`，本地已有则跳过，跳过 `origin/HEAD`）落在**解析器**里，
不再是 shell 一份 + git2 一份。

`worktree list --porcelain` 直接给 HEAD + branch，**删掉 N+1**。

`provider` 用 `remote get-url origin` 的原始 url 喂现有的 `detect_provider`（纯函数，
已有测试）。`get_git_provider`（git2 版）保留给 `pr/store.rs`（它拿的是 `&Path`，
且不在读快照链路上）。

### 3.3 仓库探测：从「前置命令」变成「快照的属性」

现在：

```rust
if !transport.is_git_repo(work_dir).await { bail!(...) }   // 1 次往返
let output = transport.run_git(&["status", ...]).await?;    // 1 次往返
```

改成：

```rust
let output = transport.run_git(&["status", "--porcelain=v2", "-z", "--branch"], work_dir).await;
// exit 128 ⇒ 不是仓库（git 的稳定行为，git-domain.md §11：行为分支走确定性 exit code）
```

**为什么这是正确的抽象**：「这个目录是不是仓库」不是独立问题，它是「读快照」的
**前置条件**。问一次 git「给我状态」，它拒绝回答本身就是答案。多问一次
`is_git_repo` 是把一个已经被回答的问题再问一遍。

`GitTransport::is_git_repo` **保留** —— 它有读快照之外的消费方（watcher 挂载判定、
`ensure_git_repo` 守卫、`tree_read` 的 gitignore 分支）。它只是不再出现在读快照路径上。

### 3.4 单一出口：`current_branch`

```rust
// common/git/parsers/branch_name.rs
/// detached / unborn 的渲染规则**唯一实现处**。
pub fn normalize_current_branch(raw: &str) -> String;
```

调用点从 6 处降到 1 处（`RepoLayout` 的解析器），其余调用点改为消费 `RepoLayout`
或 `WorkStatus`。保留的 `rev-parse --abbrev-ref HEAD` 调用只允许出现在
`local/worktree.rs` 的**兜底路径**（porcelain 缺 branch 行时）。

**渲染规则的选择**：现状 `files.rs`（进快照的那份）用 `"HEAD"`，`info.rs` 用
`"HEAD (detached)"`。R6 要求前端零变更，而进快照的是 `"HEAD"` —— 所以
`normalize_current_branch` 的 detached 结果取 **`"HEAD"`**；`info.rs` 的
`"HEAD (detached)"` 是**另一个用途**（分支面板的展示文案），不是同一个值，
故在 `RepoLayout` 里保留一个显式字段区分，或由前端渲染时决定。**设计取后者**：
后端只给事实（`"HEAD"` + `is_detached: bool`），展示文案归前端 —— 这样就不会再有
「同一个事实三种字符串」。

> 注：`GitBranchInfo.current_branch` 的字段值会因此从 `"HEAD (detached)"` 变成 `"HEAD"`
> （当 detached 时）。这是**行为变更**，必须检查前端消费点。已确认：`BranchInfo.tsx`
> 的 `currentBranch` 只用于高亮与复制，`GitCommitPanel` 只判空 —— 无字符串比较。
> 但 AC6 要求「逐字相同」，故实施时先加 `is_detached` 字段并保留旧渲染，
> 前端迁移作为**独立提交**（不在本任务）。

### 3.5 `discard.rs` 为什么不迁

`discard` 的 `parse_porcelain_z` 消费 `git status --porcelain=1 -z -- <paths>`，
目的是**写前精确分类**：哪些路径未跟踪（要 `clean -fd`）、哪些已跟踪且 Y 位非空
（要 `checkout --`）。它需要的是**给定 pathspec 的子集**，而 v2 快照是全量状态。

把它迁到 v2 会引入一个不必要的转换（全量 → 过滤），且丢不掉 v1 的 `-z` 路径处理。
**它是「写路径的输入」，不是「读路径的快照」** —— 属于 §1 划出的不同问题。

## 4. 依赖方向

```
operations/{files,info,log}
        │
        ├─→ parsers::work_status_v2 ─┐
        ├─→ parsers::layout ─────────┤
        │                            ├─→ parsers::branch_name（归一规则单点）
        └─→ transport::GitTransport ─┘
                    │
                    └─→ common::executor（脚本 / argv，红线 1）
```

`parsers` 不认识 `transport`（纯函数，输入字节输出结构）；`transport` 不认识
`parsers`。合并脚本的渲染在 `operations` 层（它知道要问哪几个问题），
解析在 `parsers`（它只认识字节）。

## 5. 备选方案与取舍

| 方案 | 效果 | 为什么不选 |
|---|---|---|
| **A 两条快照边界**（本方案） | status 3→1，info 6→1 | — |
| B 只合并 info，status 保持 3 条 | 少 5 条命令 | 留下快照内部不一致（正确性问题） |
| C 全部塞进一条命令（status + layout） | 2→1 | 两类数据一致性要求不同；脚本变长、失败归因变模糊；status 高频而 layout 低频，合并会让 layout 跟着 status 重算 |
| D 用 `git status --porcelain=v1` + 分别读 branch | 不动解析器 | 仍是多时刻拼接；v1 文本形态还要处理 C 转义 |
| E 引入 git 库（如 `gix`）读全部 | 一次读全部 | 新依赖；跨传输（WSL/SSH）根本不可用 |

**为什么不用 `--porcelain=v1` + `-z`**：v1 没有 `--branch` 的结构化输出
（`## main...origin/main [ahead 1]` 是一行给人看的文本，且 detached / unborn 形态
不稳定）。v2 的 `# branch.*` 是**机器可读**的显式字段。

## 6. 风险与已知边界

| 风险 | 说明 | 处置 |
|---|---|---|
| v2 解析器与 v1 行为漂移 | 三份消费方 + 大量测试依赖 v1 语义 | AC3 要求等价输入产出逐字相同的 `FileChange`；先写对拍测试（v1 解析 vs v2 解析同一仓库） |
| rename 顺序反转 | v2 `-z` 下是 `new\0old`（v1 行是 `old -> new`） | 解析器显式按 `-z` 记录类型 2 处理；对拍测试覆盖 |
| unmerged 是独立记录类型 | v1 是 `XY` 里的 `U`；v2 是 `u XY ...` | 解析器加 `u` 分支；映射到现有 `Modified` 语义（`FileStatus` 无 Conflict 变体） |
| `\x1e` 分隔符 | 极端文件名含 RS | refname 禁止控制字符；路径含 RS 时 `worktree list` 块内解析仍正确（只切块边界，不切块内） |
| `branch.ab` 口径 | 必须与 `rev-list` 一致 | 已实测 `2 1` ↔ `+1 -2`；对拍测试钉住 |
| 脚本形态在 Windows | Local 走 `cmd /C`，`printf '\x1e'` 不可用 | Local 走 argv + 多次调用（不合并）；脚本合并只对 WSL/SSH 启用 —— 见 §7 |
| detached 渲染变更 | `"HEAD (detached)"` → `"HEAD"` | 前端迁移独立提交；本任务保留旧渲染 |

## 7. 平台差异：脚本合并只对远端启用

`printf '\x1e'` 是 POSIX shell 语法。Local 的脚本形态走 `platform::shell_launch`
（Windows 是 `cmd /C`），`printf` 在那里不可用。

**决策**：`RepoLayout` 的取数分两条实现，由 `ExecTarget` 分派：

- **Local**：走 git2（`open_repo` + `branches` + `worktrees` + `find_remote`）——
  零进程、零往返，比任何脚本都快，且 `local/branch.rs` / `local/worktree.rs`
  已经是这个形态（本任务只做**去重**：把重复的归一规则抽到 `parsers::branch_name`，
  删掉 N+1）；
- **WSL / SSH**：走合并脚本（一次往返）。

这正是红线 10 要求的形态：平台差异落在一个分派点，业务代码调统一接口。
**不是**「为了统一而在 Windows 上模拟 `printf`」。

## 8. 测试策略

**对拍（核心手段）**：同一仓库、同一时刻，`parse_status_line`（v1）与
`parse_work_status_v2`（v2）必须产出逐字相同的 `FileChange` 列表。覆盖：

- 普通 modified / staged / untracked
- rename（含 `-z` 顺序反转）
- unmerged（`u` 记录类型）
- `?? dir/` 折叠目录（`is_dir` + 尾斜杠剥离）
- 含空格 / 非 ASCII 的路径（v2 `-z` 不转义，v1 需 `unquote_git_path`）
- 空仓库（unborn）

**纯函数直测**：`parse_work_status_v2` 的 `branch.ab` 解析（含缺失 ⇒ `(0,0)`）、
`normalize_current_branch`（detached / unborn / 普通）、`RepoLayout` 的分支去重规则。

**不建真实连接**：`RepoLayout` 的解析器吃字节，测试直接喂构造好的脚本输出。

**端到端（手工探针，验完即删）**：远端项目打开的命令数（11 → 3）与耗时。

## 9. 实施顺序的理由

1. **先写 v2 解析器 + 对拍测试**（Red → Green）：解析器是纯函数，可以先于任何调用点
   改动独立完成并验证等价性。这一步不改变任何行为。
2. **再换 status 链路**：worker 与 operations 各一处，消费已验证的解析器。
3. **然后 `RepoLayout`**：Local 先做（纯去重，行为可对拍），WSL/SSH 后做（新增脚本）。
4. **最后删重复实现**：确认无调用点后才删 `local/branch.rs` 的重复去重、
   `local/worktree.rs` 的 N+1。

这个顺序保证每一步都可独立回滚，且前一步的测试是后一步的护栏。
