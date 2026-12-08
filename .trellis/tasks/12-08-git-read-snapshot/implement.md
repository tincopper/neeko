# Implement — 执行计划

> 顺序按 design.md §9：**先做纯函数与对拍测试**（不改变任何行为），再逐个换调用点，
> 最后删重复实现。每一步都能独立回滚，前一步的测试是后一步的护栏。

## 批 1 — v2 解析器 + 对拍（不改变行为）

- [x] 1.1 新建 `common/git/parsers/work_status_v2.rs`：
      - `WorkStatus { entries, branch, ahead, behind }`
      - `parse_work_status_v2(output: &[u8]) -> Option<WorkStatus>`
      - `-z` 形态：记录以 NUL 分隔，路径恒为记录**最后一个**字段（实测：含空格 /
        tab 的路径不会被截断，`sp ace.txt` / `tab\there.txt` 均原样保留）
      - 四种记录类型：`1 XY ...`（普通）/ `2 XY ... R100 new\0old`（rename，
        **`-z` 下 new 在前、old 在后，与 v1 行的 `old -> new` 相反**）/
        `u XY ...`（unmerged，**独立记录类型**）/ `? path`（untracked）
      - `#` 开头是注释行：`# branch.head <name>`（detached 时 `(detached)`，
        unborn 时仍是分支名）/ `# branch.ab +<ahead> -<behind>`（**无 upstream 时整行缺失**）
- [x] 1.2 新建 `common/git/parsers/branch_name.rs`：`normalize_current_branch(raw) -> String`
      —— detached / unborn 的渲染规则**唯一实现处**。
- [x] 1.3 **对拍测试**（本任务的核心护栏）：同一仓库、同一时刻，
      `parse_status_line`（v1）与 `parse_work_status_v2`（v2）产出逐字相同的 `FileChange`。
      覆盖：普通 modified / staged / untracked、rename、unmerged、`?? dir/` 折叠目录、
      含空格与非 ASCII 路径、空仓库（unborn）。
- [x] 1.4 纯函数直测：`branch.ab` 解析（含缺失 ⇒ `(0,0)`）、`normalize_current_branch` 三分支。

**Gate G1**：`cargo test` 全绿，**且没有任何生产调用点被改动**（`git diff` 只新增文件
+ `parsers/mod.rs` 的 `mod` 声明）。对拍测试先 Red 后 Green —— 用它证明 v2 解析器
不是「看起来对」。

## 批 2 — 换 status 链路（3 条命令 → 1 条）

- [x] 2.1 `status_worker/worker.rs`：`git_status_porcelain` + `get_current_branch` +
      `ahead_behind` **三条命令合成一条** `status --porcelain=v2 -z --branch`，
      消费 `parse_work_status_v2`。三个 helper 函数删除（它们的唯一价值是各跑一条命令）。
- [x] 2.2 `operations/files.rs::status_porcelain`：同上；**删掉** `is_git_repo` 前置
      （exit 128 即「不是仓库」）。
- [x] 2.3 `operations/log.rs::get_ahead_behind`：保留独立实现（调用方只要 ahead/behind，
      且不在 status 链路），但非仓库判定同样不再单独往返。
- [x] 2.4 `status_worker/writer.rs::parse_porcelain`：改为 v2 入口的薄封装，或直接删除
      并让消费方调 `parse_work_status_v2`（保留一个 v1 入口给对拍测试用）。

**Gate G2**：worker 的既有测试（含「快照 entries 与 porcelain 真值逐条一致」那条）
全绿 —— 它是对拍之外的第二道护栏，说明换解析器没有改变快照内容。

## 批 3 — `RepoLayout`（Local 走 git2，WSL/SSH 走合并脚本）

- [x] 3.1 新建 `common/git/parsers/layout.rs`：`RepoLayout` + 解析器（吃脚本字节）。
      - 分支去重规则（`origin/x` → `x`，本地已有则跳过，跳过 `origin/HEAD`）落在此处；
      - worktree 的 `branch` 必须剥 `refs/heads/` 前缀 —— 前端 `filterWorktreeBranches`
        用 `wt.branch` 做集合排除，带前缀就永远排除不掉（**实测确认的契约**）；
      - `detached` 行 ⇒ branch 取归一值。
- [x] 3.2 `common/git/operations/info.rs`：`get_git_info_shell` / `get_git_branch_info_shell`
      改为一次取数 + 消费 `RepoLayout`。
- [x] 3.3 WSL/SSH 的合并脚本（`\x1e` 分隔，理由见 design §3.2）：
      ```sh
      cd '<work_dir>' || exit 128
      git for-each-ref --format='%(HEAD)|%(refname)' refs/heads refs/remotes; printf '\x1e'
      git worktree list --porcelain;                                            printf '\x1e'
      git remote get-url origin 2>/dev/null
      ```
- [x] 3.4 Local 侧走 git2 取数（不合并脚本：`printf` 在 Windows `cmd /C` 下不可用，
      见 design §7）。**只做去重**，不改变取数方式。

**Gate G3**：`get_git_info` 的 Local 与远端两条路径产出逐字相同的 `GitInfo`
（对拍：同一仓库，git2 路径 vs 脚本路径）。

## 批 4 — 删重复实现

- [x] 4.1 `local/worktree.rs`：删掉每个 worktree 的两次 `rev-parse`（N+1），
      改从 `worktree list --porcelain` 直接取 HEAD + branch。**注意**：该文件的
      归一逻辑（`CheckoutPath::resolve` → `identity()`）是红线 12 的落点，**必须保留**。
- [x] 4.2 `local/branch.rs`：与 `info.rs` 重复的去重规则改为调 `parsers::layout` 的
      同一份实现（或整函数改为薄封装）。
- [x] 4.3 `rev-parse --abbrev-ref HEAD` 的调用点从 6 处降到 1 处（只剩
      `local/worktree.rs` 的兜底路径，porcelain 缺 branch 行时）。
- [x] 4.4 `operations/{sync,files,info}.rs` 里各自的 `trim` + 判空 + 判 `"HEAD"`
      一律删除，改调 `normalize_current_branch`。

**Gate G4**：`grep -rn 'abbrev-ref' src-tauri/src --include='*.rs'` 的结果只剩兜底那一处
（测试文件除外）。

## 批 5 — 端到端与收尾

- [x] 5.1 远端实测（Lima VM `127.0.0.1:2222`，连接复用后，5 次均值）：

      | 场景 | 改造前 | 改造后 | 倍数 |
      |---|---|---|---|
      | git info 链路 | 6 条命令 64.8ms | 1 条脚本 19.0ms | **3.4×** |
      | 打开项目全链路 | 11 条命令 106.1ms | 3 条命令 38.6ms | **2.75×** |
      | 单次 `status`（真实调用） | — | 9.8ms | — |
      | 单次 `ahead_behind` | — | 8.4ms | — |

      远端实测产出正确：`branch=master`、`branches=24`、`provider=GitHub`、worktree 正确。
- [x] 5.2 `cargo test` 全绿；`cargo clippy --all-targets -D warnings` 干净。
- [x] 5.3 仓库护栏 45/45 通过。
- [x] 5.4 spec 同步：`git-domain.md` 增「读路径的快照边界」条目
      （两条快照 + v2 解析入口 + `\x1e` 分隔 + 平台分派）。
- [x] 5.5 探针文件（`src-tauri/tests/tmp_*.rs`）删除。

## 回滚点

| 回滚 | 操作 | 影响 |
|---|---|---|
| 批 2 失败 | 保留批 1（未被消费） | 无行为变化 |
| 批 2 换解析器后快照内容变了 | revert 该批 | 回到 3 条命令（慢但一致性问题仍在） |
| 批 3 远端脚本失败 | 远端回落原 6 条 argv 调用 | 只损失性能，功能不变 |
| 批 4 删出问题 | revert 该批 | 重复代码回来，功能不变 |

**关键回滚约束**：批 2 与批 1 的解析器**必须同进同退** —— 只回滚调用点而留下解析器
是无害的（死代码），但只回滚解析器而留下调用点会编译不过。

## 已知未做（明确记录）

1. **`discard.rs` 的 v1 `-z` 解析不迁 v2**：它消费的是「给定 pathspec 的子集」，
   是写路径的输入，不是读快照（design §3.5）。
2. **`GitBranchInfo.current_branch` 的 detached 渲染**：本任务保留旧值
   `"HEAD (detached)"`，只把归一规则收成一份；前端迁移（改用 `is_detached` 字段）
   作为独立提交，避免跨栈变更混进本任务。
3. **`collapsed_probe.rs` 的 `ls-files -z`**：它问的是「这个折叠目录下有哪些文件」，
   不是工作区状态，不属于两条快照边界。
4. **不做 git 命令缓存层**：`cache/` 已存在，本任务不扩展其覆盖面。

## 实施记录（完成时补）

### 对拍测试抓到的两个真实差异

写 v2 解析器时，对拍测试（v1 解析 vs v2 解析同一仓库）**立刻**抓到两处肉眼不可见的偏差：

1. **v2 用 `.` 表示「该侧未修改」，v1 用空格**。`FileChange.index_status` / `worktree_status`
   直接透传 XY 字符，前端 `gitStatusGroups` / `conflictEntry` 按空格判「该侧无变更」——
   若原样透传 `.`，冲突分组与 discard 意图判定会全线错位。
2. **unmerged 记录的字段数是 8 不是 9**（`u XY sub m1 m2 m3 mW h1 h2 h3 <path>`），
   我最初按 9 跳过，导致 `path` 取到空串、冲突文件整条丢失。

这两处都是「看起来对、跑起来错」的典型 —— 对拍的价值就在这里。

### 额外的重复发现（计划外）

实施中发现两处设计文档没列出的重复：

1. **`operations/worktree.rs` 有第三份 worktree 解析实现**（`parse_worktree_list`），
   自带一份归一（`normalized_worktree`）。已改为调 `parsers::layout`。
2. **`ShellLocalTransport` 测试替身在 `conflict/tests.rs` 里私有实现**，而 `info/tests.rs`
   的对拍需要同一份。已收到 `common::testing::ShellLocalTransport`（第 2 份即收，
   不等第 3 份）。

### 设计调整：脚本入口属于 transport

原计划让 `info.rs` 直接调 `core::exec::collect_script`。实施时发现这绕过了
`GitTransport`：测试替身完全测不到该路径（实测对拍失败），且「git 怎么跑」出现第二处
事实源。改为新增 `GitTransport::run_git_script`，**默认实现返回 `Err`**（不声明支持的
impl 显式报错，而不是静默降级成空数据）。

### Gate 结果

- G1：`cargo test` 全绿，且批 1 未改任何生产调用点（`git diff --stat` 仅新增文件）。
- G2：worker 31 条测试全绿（含「快照 entries 与 porcelain 真值逐条一致」那条）。
- G3：`operations/info/tests.rs` 两条对拍 —— Local git2 路径与脚本路径产出逐字相同的
      `RepoLayout`（分支清单、worktree 路径/分支/HEAD、provider）。
- G4：`grep abbrev-ref` 生产代码只剩 3 处，均有正当理由（`sync` 的 detached 拒绝语义 ×2、
      `origin/HEAD` 默认分支查询 ×1）；6 处各自的归一已收敛到 `normalize_current_branch`。
- 收尾：`cargo test` 3710 passed；`cargo clippy --all-targets -D warnings` 干净；护栏 45/45。
