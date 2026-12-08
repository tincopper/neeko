# git 读路径：一次调用一份快照，收敛重复实现

## Goal

把 git 的**读**路径从「多条命令拼一个结果」改成「一次调用给出一个一致快照」，
并把重复的 branch / worktree / 仓库探测实现收敛到单一出口。

两个目标不是并列的 —— 第二个是第一个的前提：只有先承认「一次读取 = 一份快照」，
才能看清那些散落的单命令读取其实都在各自拼装同一份快照的碎片。

## 背景与实测（2026-12-08）

### 现状：一次打开远程项目 = 11 条 git 命令

| 链路 | 命令 | 条数 |
|---|---|---|
| `get_git_info` | `is_git_repo` / `rev-parse HEAD` / `branch` / `branch -r` / `worktree list` / `remote get-url` | 6 |
| `status_porcelain` | `is_git_repo` / `status` / `rev-parse HEAD` | 3 |
| `get_ahead_behind` | `is_git_repo` / `rev-list` | 2 |

连接池（`12-08-ssh-connection-pool`）已经把握手摊平成每条 ~12ms，所以现在**每条命令的
边际成本**才是重点。实测（同一台 Lima VM，连接复用后）：

| 动作 | 耗时 |
|---|---|
| 纯 SSH 往返（不跑远程进程） | 7.3ms |
| 往返 + 起一个非 git 进程 | 9.0ms |
| 往返 + 远程 `git rev-parse` | 11.8ms |
| 往返 + 远程 `git status` | 12.0ms |
| **单次往返跑 4 条 git** | **13.1ms** |

⇒ 每条命令的边际成本 ≈ 7ms 往返 + 4ms 进程启动。11 条 = ~130ms，合并后 3 条 = ~35ms。

Local 侧实测（`git status` 是唯一的重命令，其余都是进程启动开销）：

| 命令 | 耗时 |
|---|---|
| `git status --porcelain` | 32.4ms |
| `git status --porcelain=v2 -z --branch` | 33.2ms |
| `git rev-parse --abbrev-ref HEAD` | 7.6ms |
| `git rev-list @{upstream}...HEAD` | 9.4ms |
| `git branch --format` | 8.5ms |
| `git worktree list --porcelain` | 8.6ms |

⇒ Local 侧 status 链路 49ms → 33ms；info 链路 41ms → 17ms。

### 但真正的理由不是性能，是一致性

status 链路现在是三条**顺序**命令：

```
git status --porcelain   →  entries
git rev-parse HEAD       →  branch
git rev-list @{upstream} →  ahead/behind
```

中间若有 commit / checkout / fetch，这三份数据来自**不同时刻** —— 快照内部不一致
（branch 是新的、entries 是旧的、ahead 是更旧的）。这不是性能问题，是正确性问题：
快照的语义是「这一瞬间该单元的状态」，三份独立读取无法满足这个语义。

`git status --porcelain=v2 --branch` **一次输出全部四类**：

```
# branch.oid 9c12ee2c...
# branch.head main
# branch.ab +1 -2
2 R. N... ... R100 new.txt	old.txt
? newdir/
```

已实测确认的语义对齐：

- `branch.ab` 的 `+ahead -behind` 与 `rev-list --left-right --count` **口径一致**
  （实测 `2 1` ↔ `+1 -2`）；
- 无 upstream 时 `branch.ab` **整行不出现** ⇒ 正好对应现有的 `(0,0)` 语义；
- detached ⇒ `# branch.head (detached)`；unborn ⇒ `# branch.oid (initial)`；
- 非仓库 ⇒ exit 128 ⇒ 可**替代** `is_git_repo` 那一次往返（省一条命令）；
- 配 `-z` 可彻底绕开 C 转义（`git-domain.md` §8 本来就要求「能用 `-z` 就用 `-z`」）。

### 重复实现清单（调研结果）

| 重复点 | 份数 | 位置 |
|---|---|---|
| `rev-parse --abbrev-ref HEAD` + detached 归一 | **6** | `info.rs`(→`HEAD (detached)`) / `files.rs`(→`HEAD`) / `sync.rs`×3(→原样) / `local/worktree.rs`(→`HEAD`) |
| 分支清单（local + remote 去重） | **2** | `info.rs`（shell）/ `local/branch.rs`（git2），**逐字重复**同一套 `origin/x` → `x` 去重 |
| worktree 清单 | **2** | `operations/worktree.rs`（shell，1 条命令）/ `local/worktree.rs`（git2，**每个 worktree 再跑 2 条 `rev-parse`** = N+1） |
| porcelain 解析 | **3** | `parsers/status.rs`（v1 文本）/ `discard.rs::parse_porcelain_z`（v1 -z）/ `collapsed_probe.rs` |
| 仓库探测 | **3** | `transport.is_git_repo` / `local::is_git_repo` / `operations` 里各写一遍 `bail!("not a git repository")` |

其中 `local/worktree.rs` 的 N+1 最刺眼：`git worktree list --porcelain` 的每条记录
**已经包含** `HEAD <sha>` 与 `branch refs/heads/<name>`，再对每个 worktree 跑
`rev-parse --abbrev-ref HEAD` + `rev-parse HEAD` 是把已有数据重新问一遍。

## Requirements

### R1 一次调用 = 一份快照（status 链路）

- `status` 的四个维度（entries / branch / ahead / behind）必须来自**同一次** git 调用。
- 唯一实现：`git status --porcelain=v2 -z --branch`。
- 四个维度任一缺失时的语义**逐字保持**现有行为：
  - 无 upstream ⇒ `(0, 0)`，不是错误；
  - detached ⇒ branch 取现有渲染（不得改变前端依赖的字符串）；
  - unborn ⇒ entries 为空、branch 为分支名；
  - 非仓库 ⇒ 现有错误语义（见 R5）。

### R2 一次往返 = 一份 info（git info 链路）

- `get_git_info` 的四个维度（current_branch / branches / worktrees / provider）合并为
  **单次往返**的一条脚本。
- 脚本形态（`script` 而非 `argv`）是必需的：要串起多条 git 命令，`command-execution.md`
  §2 明确 script 形态适用于「确有管道 / 重定向 / 用户给定命令串」的场景。
- 输出用**不可出现在 git 输出中的分隔符**（`git-domain.md` §8：优先 `-z` 而非换行），
  不得用 `\n` 分隔不同命令的输出块 —— 分支名可以合法地含空格，路径可以含换行。

### R3 仓库探测不单独成命令

- `status` 链路：`porcelain=v2` 的 exit 128 即「不是仓库」，**删掉**那次
  `is_git_repo` 往返（原先每链路一次，共 3 次）。
- `git info` 链路：脚本自身 exit code 判定，同样不单独探测。
- 保留 `GitTransport::is_git_repo` —— 仍有非「读快照」的消费方
  （watcher 挂载判定、`ensure_git_repo` 守卫、`tree_read` 的 gitignore 分支）。
  它只是不再出现在**读快照**的路径上。

### R4 重复实现收敛到单一出口

- **分支名**：一个 `current_branch` 读取出口，detached 渲染由**该出口**决定；
  6 处调用点改为调它，禁止各自 `trim` + 判空 + 判 `"HEAD"`。
- **分支清单**：一个实现（含 local + remote 去重规则），git2 与 shell 两条路径
  **不得各写一份**。
- **worktree 清单**：一个实现；Local 侧**禁止**对每个 worktree 再跑 `rev-parse`
  （数据已在 `worktree list --porcelain` 里）。
- **porcelain 解析**：v2 解析器成为唯一读路径解析入口；`discard.rs` 的 v1 -z 保留
  （它的消费方是**写前的精确分类**，与读快照不是同一件事，见 design.md §5）。

### R5 错误语义不变

- 非 git 仓库在 `get_git_info` 仍是 `Ok(None)`（不是 `Err`）—— 这是 `12-07` 刚建立的契约，
  本次不得回退。
- `get_git_branch_info` 仍返回 `Err`（调用方只问已确认是仓库的项目）。
- `status_porcelain` / `get_ahead_behind` 的非仓库行为保持 `bail!`。

### R6 前端契约零变更

- `FileChange` 的 `index_status` / `worktree_status`（porcelain XY 字符）语义逐字不变 ——
  `gitStatusGroups.ts` / `conflictEntry.ts` 依赖它们区分冲突与普通修改。
- `GitStatusSnapshot` 的字段与 `version` 语义不变。
- `GitInfo` / `GitBranchInfo` 的字段不变。

## Acceptance Criteria

- [x] AC1 status 链路只发 **1 条** git 命令（现 3 条），且四维度来自同一次调用。
- [x] AC2 `get_git_info` 只发 **1 次往返**（现 6 条）。
- [x] AC3 v2 解析器与 v1 解析器在**等价输入**上产出逐字相同的 `FileChange`
      （rename 顺序反转、unmerged 独立记录类型、`?? dir/` 折叠目录、C 转义路径全部覆盖）。
- [x] AC4 `branch.ab` → `(ahead, behind)` 与 `rev-list --left-right --count` 口径一致；
      无 upstream ⇒ `(0,0)` 且**不报错**。
- [x] AC5 非仓库：`get_git_info` ⇒ `Ok(None)`；`status` / `ahead_behind` ⇒ `Err`（行为与现在逐字相同）。
- [x] AC6 detached HEAD 的 `current_branch` 字符串与现在**逐字相同**（前端依赖）。
- [x] AC7 Local 侧 worktree 清单不再有 N+1（`worktree list --porcelain` 一条命令产出全部字段）。
- [x] AC8 `rev-parse --abbrev-ref HEAD` 的调用点从 6 处降到 1 处（单一出口）。
- [x] AC9 `cargo test` 全绿；`cargo clippy --all-targets -D warnings` 干净。
- [x] AC10 仓库护栏 45/45 通过。
- [x] AC11 端到端实测：打开远程项目的 git 命令数 **11 → 3**（106.1ms → 38.6ms，2.75×）；
      git info 链路 6 → 1（64.8ms → 19.0ms，3.4×）。数字记录在 implement.md。

## Constraints

- **不改写操作**（stage / commit / push / pull / discard 的 git 命令逐字不动）；
  本任务只碰读路径。`discard.rs` 的 v1 -z 解析保留原样。
- **不引入新依赖**。
- 脚本合并必须走 `common/executor`（红线 1），不得在 git 域内自造进程调用。
- 远端路径不得经宿主 `std::path`（`checkout_path` 的既有契约）。
- 阻塞 fs（`canonicalize` / `exists`）必须留在 `spawn_blocking`（红线 3）。
- 测试夹具一律 `tempdir()` 推导（红线 13）。
- 换行不做字节级断言（红线 11）。

## Non-Goals

- 不合并写操作命令（`git add` + `commit` 之类有原子性语义，合并会改变失败模式）。
- 不动 `terminal/remote.rs` 的 PTY 会话。
- 不做 git 命令缓存层（`cache/` 已存在，本任务不扩展其覆盖面）。
- 不把 `discard.rs` 的 v1 -z 解析迁到 v2（理由见 design.md §5）。
- 不改前端任何代码（R6）。

## Notes

- 关联红线：1（统一命令执行接口 —— 脚本走 executor）、3（阻塞 I/O 隔离）、
  5（事件名，本任务不新增事件）、12（路径身份，worktree 清单的 `identity` 渲染不变）。
- 关联 spec：`git-domain.md` §8（`-z` 与 quoting）、§9（只读语义由执行层注入）、
  §11（行为分支走确定性 exit code）、§12（单元身份）。
- 前置任务：`12-08-ssh-connection-pool`（已完成，把握手摊平，本次优化才看得见边际成本）。
- 本任务是「减少重复功能和重复逻辑」的具体化：R1/R2 消除**调用侧**的重复拼装，
  R4 消除**实现侧**的重复代码。
