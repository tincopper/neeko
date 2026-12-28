# Git 域规范（历史展示范围 + refs 分类 + stash）

> 后端 `common/git/` 与 `git/commands.rs` 的可执行契约，防止历史展示范围与 refs 分类回归。

---

## 1. 历史展示范围 = 当前 checkout 分支（HEAD）

**规则**：`get_commit_log`（`operations.rs` 的 transport 版与 `local.rs` 的同步版）必须固定
`git log --format=... --decorate=full --topo-order HEAD`，**禁止使用 `--all`**。

**原因**：`git log --all` 会遍历所有 refs 命名空间（`refs/synara/*`、`refs/aider/*`、`refs/stash` 等），
把第三方工具私有 checkpoint refs 混入用户历史视图。HEAD 范围语义：展示当前 checkout 分支的提交，
分支切换由 Changes 面板的 BranchSwitcherPanel 完成，历史自动跟随（前端 `onRefreshGit → refresh` 链路）。

**代码参照**：`src-tauri/src/common/git/operations/`（`get_commit_log`）、
`src-tauri/src/common/git/local/`（`get_commit_log`）。两处必须保持同一「HEAD + refs 过滤」语义。

**禁止**：
- ❌ `git log --all` / `git log --branches` / `git log --remotes` 等混排多 refs 范围的调用
- ❌ 前端新增历史范围切换 UI（范围绑定 HEAD，切换发生在 Changes 面板）

## 2. refs 分类纯函数（`common/git/refs.rs`）

`parse_decorate_refs(decorate: &str) -> Vec<ParsedRef>` 解析 `%D` decorate 字符串，按 **refs 命名空间前缀**
分类，**不硬编码任何具体工具名**：

| decorate 输入 | 分类 | 短名示例 |
|---|---|---|
| `HEAD -> refs/heads/…` | Branch | `main` |
| `HEAD`（detached 单独） | Branch | `HEAD` |
| `refs/heads/…` | Branch | `feature` |
| `refs/remotes/…` / `HEAD -> refs/remotes/…` | Remote | `origin/main` |
| `refs/tags/…` / `tag: …` / `HEAD -> refs/tags/…` | Tag | `v1.0.4` |
| `refs/stash` / `HEAD -> refs/stash` | Stash | `stash` |
| 其它 `refs/*` 命名空间（`refs/synara/*`、`refs/aider/*`、`refs/bisect/*`…） | **丢弃** | — |

**规则**：
- `HEAD ->` 前缀只对 heads/remotes/tags/stash 四种已知命名空间放行；指向其它 `refs/*` 的
  `HEAD -> refs/xxx` 一律丢弃（工具私有 refs 永不渲染）。
- `stash` 属于用户自有状态，**必须保留**为 Stash 分类，与其它工具私有 refs 区别对待。
- `RefKind` serde 序列化为小写字符串（`branch`/`remote`/`tag`/`stash`），与前端 `ParsedRefKind` 对齐。

## 2b. 分支目录与 checkout 目标必须保留 ref 来源

分支切换面板消费的 `GitInfo.branches` / `GitBranchInfo.branches` 是一个来源保留的 tagged union，不能压扁为字符串后再由前端猜测：

```rust
#[serde(tag = "kind", rename_all = "snake_case")]
enum GitBranchRef {
    Local { name: String },
    Remote { remote: String, name: String },
}
```

- `refs/heads/feature/login` 必须是 `Local { name: "feature/login" }`；`/` 是分支名数据，不是 remote 判据。
- `refs/remotes/origin/feature/login` 必须是 `Remote { remote: "origin", name: "feature/login" }`；远程名与分支名都要保留，`*/HEAD` symbolic ref 丢弃。
- Local git2 与 WSL/SSH shell 两条读取路径共用同一个纯构造函数，保留 local/remote 同名的完整事实；UI 可以在投影层隐藏重复候选，但后端不能丢 ref。
- checkout 命令接收 `GitBranchRef`。Local 目标执行 `git checkout <name>`；Remote 目标执行 `git checkout --track -b <name> <remote>/<name>`，所有字段作为独立 argv 传给 `GitTransport`，禁止把显示标签当命令目标。
- 远程 checkout 只使用现有 remote-tracking ref，不自动 fetch；本地同名分支或缺失 ref 的失败必须上浮，禁止降级为 detached HEAD。

## 3. `CommitEntry` 的 refs 语义

- `refs: String`：**仅含可展示类别的过滤后 decorate 子串**（如 `main, origin/main, v1.0.4`），
  由 `parse_commit_log_output` 从 `refs_list` 短名 join 生成。空串时前端 `formatRefs` 天然返回 null。
- `refs_list: Vec<ParsedRef>`：结构化分类结果（新增字段，`#[serde(default)]` 保证向后兼容），
  前端可直接按 `kind` 染色渲染。

## 4. Stash 查询命令

- `operations::get_stash_list`：`git stash list --format=%gd%x00%gs%x00%H%x00%aI`，`parse_stash_list`
  解析 NUL 分隔；`branch` 从 `%gs` 前缀提取（`WIP on <b>:` / `On <b>:`），失败回退空串；空输出 → 空 Vec。
- `operations::get_stash_files`：`git stash show --numstat <selector>` + `--name-status <selector>`，
  解析复用 `parse_numstat_with_status`。
- 命令层（`git/commands.rs`）只做透传：`get_stash_list(project_id, worktree_path)` /
  `get_stash_files(project_id, selector, worktree_path)`，保持极薄；注册于 `neeko_invoke_handler!`。
- 三态（本地 / WSL / SSH）一律走 `GitTransport` 统一接口，禁止裸 `std::process::Command`。

### 4b. Stash 内容查看与操作命令

- `operations::get_stash_file_diff`：**`git stash show -p <selector> -- <path>` 不支持路径参数**
  （报 "Too many revisions specified"），必须用 `git diff <selector>^ <selector> -- <path>`（带
  `full_diff_context_arg` 上下文行数），解析复用 `parse_unified_diff` + `collapse_diff_context`。
- `operations::stash_apply`：`git stash apply <selector>`，**条目保留**；成功返回
  `StashActionResult { success: true }`。
- `operations::stash_pop`：`git stash pop <selector>`，**条目移除**；冲突时 git 返回非零，
  **条目保留**并返回 `success: false` + stderr 消息。
- **错误分流（`operations::stash_action_result`）**：`downcast_ref::<GitExecError>` 后按
  `ErrorKind` + 操作级 marker（`STASH_OP_FAILURE_MARKERS`：`CONFLICT (content):` /
  `would be overwritten by merge` / `log for 'stash' only has` / `No stash entries found.` 等，
  同时检查 stderr 与 stdout）判定 —— 操作级失败 → `success: false` + git 原始消息；系统级错误
  （Auth / AuthSsh / Network / Ambiguous / NoUpstream）与非 `GitExecError`（spawn 失败、timeout）
  → 原样上抛 `Err`，走 `AppError` 传导，禁止伪装成 `success: false`。
- **冲突消息源**：真实 3-way 冲突的 `CONFLICT (content): ...` 落在 **stdout**（stderr 为空），
  本地改动冲突（`would be overwritten by merge`）在 stderr；`stash_action_result` 在 stderr 为空时
  从 stdout 提取首个 CONFLICT 行作为 `message`，避免 toast 空消息。
- `StashActionResult { success: bool, message: String }`：前端据此决定 toast 文案与是否刷新。
- 命令层透传：`get_stash_file_diff(project_id, selector, path, collapse)` /
  `stash_apply(project_id, selector, worktree_path)` / `stash_pop(project_id, selector, worktree_path)`。

### 4c. Stash diff 前端复用

- `DiffSource` 增 stash 变体 `{ type: 'stash'; projectId: string; selector: string }`；
  `useDiffData.fetchDiff` 对 stash 分支优先走 `ProjectCommands.getStashFileDiff`（`DiffView` 透传
  `commands` prop），无 commands 时回退 `gitApi.getStashFileDiff`。
- `StashPanel` 点击文件**打开 diff tab**（复用 history 打开 diff 文件的机制：git feature 域 hook
  `useOpenStashDiff` → `addTab` + `activateTab`，diffSource 为 stash 变体），tab 标题 `stash@{n}: <message>`；
  Apply / Pop 在底部操作栏（列表视图），操作中 loading 禁用，成功后刷新列表 + 触发 Git 面板刷新。

## 5. Diff 缓存正确性契约（`common/git/cache/`）

**原则**：diff 是派生值 `f(HEAD, index, 工作区文件)`，缓存正确性靠**输入指纹自洽**，
不依赖任何事件失效（notify 会丢事件；事件只影响前端"何时重拉"的新鲜度，不影响正确性）。

- **唯一缓存所有者 = 后端**：`DIFF_CACHE`（LRU，cap 50）是 diff 内容唯一缓存；前端是**无状态消费者**，
  每次展示/聚焦直接 `get_file_diff`，不得持有跨挂载的模块级 diff 缓存。
- **工作区 diff**（`get_cached_worktree_diff`）：命中判据 = 下方「全输入指纹」，任一输入变化即重算并刷新；
  文件删除/新增（`None↔Some`）同样触发重算。指纹类型（`DiffInputFingerprint`）与采集函数
  （`capture_diff_input_fingerprint`）是 `cache/file.rs` 的**私有实现细节**，模块只对外暴露 `get_cached_worktree_diff`。
- **单文件 diff 语义（三态 + 基线统一）**：`get_file_diff` 的产物只有三种合法形态，与 transport 无关：
  ① 已跟踪且相对 HEAD 无改动 → `hunks` 为空；② 已跟踪且有改动 → 对应 hunk；③ 未跟踪/新文件 → 全 `Added`。
  **空 hunk 只表示 ①，绝不等于 ③** —— untracked 必须由差分引擎自身纳入（git2 需同时置
  `include_untracked` + `recurse_untracked_dirs` + `show_untracked_content`，缺 `show_untracked_content`
  只会有 delta 名、无 patch 行），shell 分支用 `git ls-files --others --exclude-standard` 显式判定后
  才补 `Added`。基线两端一律「工作区 vs HEAD」（shell = `git diff HEAD`；unborn HEAD 退回
  `git diff`，与 git2 的 `diff_index_to_workdir(None)` 同义）。回归：
  `local::diff::clean_tracked_file_has_no_hunks`、`operations::file_diff_shell_clean_tracked_file_yields_no_hunks`、
  `git_test::get_file_diff_on_clean_tracked_file_has_no_hunks`（历史缺陷：「hunks 为空 ⇒ 读工作区字节伪造全 Added」
  让已提交的干净文件整篇显示为新增行）。
- **命中指纹 = diff 全输入**：缓存条目存 `capture_diff_input_fingerprint` = `f(HEAD oid, index 文件指针, 工作区文件指针)`。
  任一变化即失效重算 —— 只比工作区文件是错的：外部 `commit`／`checkout` 会移动 HEAD 而文件不动，
  `git add` 会改 index 而文件不动，两者都会命中 commit 前的旧 diff（「已提交却仍显示变更高亮」）。
  index 位于该单元自己的 gitdir（linked worktree = 私有 gitdir），只能经 `Repository::path()` 取得。
  回归：`worktree_diff_recomputes_when_head_moves`、`worktree_diff_recomputes_when_index_changes`。
- **键隔离**：`{repo}:{path}:collapse={bool}`，collapse 不同各自缓存。
- **失效**：`invalidate_repo_caches` 仅覆盖 git 写操作（branch 切换 / commit / stash 等 HEAD 或 index 变化）；
  普通文件编辑**不**清缓存——由输入指纹校验兜底，保证"后端永远返回当前磁盘真相"。
- **远程/WSL**：`open_repo` 仅 `ExecTarget::Local` 返回 `Some`，其余走 shell 分支**不缓存**（每次现算）；
  前端靠"显示即拉 + 手动刷新"保证新鲜。
- **阻塞 I/O**：`capture_diff_input_fingerprint` 内含 `Repository::open` / `std::fs::metadata`，只能在
  `spawn_blocking` 内调用（`operations::get_file_diff` 已包裹）。

### 5b. IPC 载荷封顶（红线 4）

`full_diff_context_lines` 只约束 **context** 行，`Added` / `Removed` 不受其约束：一个超大改动
（尤其未跟踪新文件被整份读入）仍可让 `get_file_diff` 的 JSON 超过 2MB。

- **唯一实现 = `parsers::cap_diff_payload`（纯函数），所有 `DiffResult` 出口都必须过它**：
  已接线于 `operations::get_file_diff`（派发缝，覆盖 local git2 / shell 与未来 transport）与
  `operations::log::get_revision_file_diff`（覆盖 commit / stash 文件 diff）。禁止各分支自造护栏。
- **判据 = 目标度量本身**：每行经真实序列化器（计数 sink，`serde_json::to_writer`，不分配）量出
  JSON 字节数，再叠加 hunk / 顶层结构开销；**禁止用「内容长度 × 近似转义系数」** —— 控制字符
  JSON 转义最长 6×（`\x01` → `\u0001`），任何近似系数都会被击穿。预算 `DIFF_PAYLOAD_MAX_BYTES`
  = 1.5MB，给结构开销与命令封装留 0.5MB 余量。
- **截断语义**：超预算即从截断点丢弃该行及之后所有 hunk，被截断 hunk 若为空则一并清除；`truncated = true`。
- **用户可见面（必须）**：diff 视图必须消费 `truncated` —— `DiffContent` 是 unified / split 表格的
  **唯一渲染实现**，`SingleDiffBody`（单文件）与 `FileDiffSection`（多文件，含 combined）都经它渲染；
  其内联的 `DiffTruncatedNotice` 显隐**只由 `truncated` 决定、与 hunk 数正交**。**含「截断到 0 hunk」
  （单行即超预算）**：此时只渲染提示，禁止退化为「No changes」。**编辑器高亮**（`deriveFileLineChanges`）
  是另一类消费者，接受部分渲染、不承担告知义务（告知义务归 diff 视图）。禁止后端置位、diff 视图静默丢弃。
- **回归**：`diff_payload_cap_tests`（含 **控制字符 6× 转义下 `serde_json::to_vec` ≤ 2MB** 硬断言、
  计量与真实序列化一致）、`file_diff_shell_caps_oversized_untracked_payload`、
  `file_diff_caps_oversized_untracked_payload`（派发缝）、`get_commit_file_diff_caps_oversized_payload`
  （revision 出口）、`DiffTruncationNotice.test.tsx`（前端：有 hunk / 无截断 / **截断到 0 hunk** 三态）。

### 5c. 冲突读路径的三态契约（index unmerged stages）

**冲突文件不属于 §5 的三种 diff 合法形态**（干净 → 空 hunk / 有改动 → hunk / 未跟踪 → 全 `Added`）。
它有自己的三态契约，与单文件 diff 三态**同族但独立**：读命令是
`common/git/operations/conflict.rs::read_conflict_stages`，命令层 `git/commands/conflict.rs::get_conflict_stages`
（红线 6：只校验 + 调度），前端入口是 `DiffRevision` 的 `{ type: 'conflict' }` 变体（不新增 `TabData.kind`、
不新增地址类型）。

- **契约 ①无 unmerged 条目 → `Err`**（不是空冲突）：语义 = 调用方回退普通 diff 视图。这是
  **正常收敛**而非错误 —— 决议写回后 unmerged 消失，前端据此从冲突视图回到普通 diff（R10）。判断
  「空即已解决」的歧义被这条契约消除。
- **契约 ②有 unmerged 条目 → 返回三侧现状，缺失 stage 以 `content: None` 上浮**。`null` 是**语义**
  （该 stage 不存在：DU 的 ours / UD 的 theirs / AA 的 base），`''` 是**内容**（该侧确实是空文件）。
  两者 UI 必须渲染成不同东西（「我方已删除」≠「空文件」）。**禁止** `unwrap_or_default()` / `unwrap_or("")`
  作用于 stage 内容取值路径 —— 把「删除」画成「空文件」既误导又丢掉决议依据。
- **契约 ③binary → `kind = Binary`，三侧不解码内容**（判据与 `common/file/reader.rs::is_binary_file`
  同：前 8KB 含 `0x00`）。乱码不进 IPC。

**真值来源 = index 的 unmerged stages（1/2/3），不是工作区 `<<<<<<<` marker 字节。** marker 是合并尝试的
**渲染产物**：modify/delete、binary、rename/rename 三类**根本没有 marker**，rename/rename 的三侧连路径
都不同 —— 「读工作区找 marker」在这四类上必然静默失真。实测（本仓 2026-10-14，临时仓库）：

```bash
# 冲突类型 × marker / stage 分布（`git ls-files -u` 与工作区字节）
#   双方改同文件 UU：1+2+3，有 marker
#   双方各自新增 AA：2+3（无 base），有 marker
#   我方删/对方改 DU：1+3（无 ours），无 marker
#   我方改/对方删 UD：1+2（无 theirs），无 marker
#   双方都删 DD：无 unmerged 条目（不进 status）
#   rename/rename：三侧路径各不相同
```

**两 transport 同契约**：`conflict/local.rs`（git2，红线 3：整体 `spawn_blocking`）与 `conflict/shell.rs`
（WSL / SSH，`git ls-files -u -z` + `git cat-file blob` + `git merge-file -p --object-id --diff3`）
必须行为一致，已用 `ShellLocalTransport` 夹具（`open_repo_async` 恒 `None` → 走 shell）同时对两条路径断言。
**区域合并只对 `is_region_mergeable()` 为真的两个 kind（`both_modified` / `both_added`）成立** ——
这不是实现能力限制，而是决议语义：`modify_delete` 的一侧内容是「这个文件不存在」，对它做区域合并后选
「删除侧」只能写出一个**空文件**；缺 base（AA）用**字面量构造的空 `IndexEntry`**（local）或
**空 blob 的 oid**（shell）提交 merge（实测可用）。

**领域算法不得按 transport 各写一份（跨实现重复 = 分叉温床）**：`any_binary` / `paths_differ` /
`classify` / `ConflictStages` 构造 / 区域构建这套语义**与传输方式无关**，只与「三侧现状」有关，因此住在
`conflict/probe.rs`（两侧共用的纯逻辑所有者）：`ConflictSides`（三侧探测结果）→ `assemble_stages`
（**`ConflictStages` 的唯一构造点**）→ `attach_regions`（`merged` 与 `regions` 一起赋值，同一语义动作）。
`local.rs` / `shell.rs` 只保留「怎么取三侧字节 + 怎么取 merge 文本」。本任务在这条上踩过两次：
`other_commit` 的 `.ok()?` 语义漂移（下方）与 `size` 的 lossy 长度分叉都只在**一侧**发生。

**`region_mergeable` 上 wire，前端不得重算**：`ConflictStages.region_mergeable: bool`
= `kind.is_region_mergeable()`，在 `assemble_stages` 里派生**一次**。前端只读该字段决定
「渲染区域列表 vs 不透明状态卡」，不得自持 `kind === 'both_modified' || 'both_added'`（同一条领域判据
的第二份实现，改一处必漏另一处），也不得用 `merged != null` 反推 —— `merged` 是**派生展示数据**，
其存在与否由载荷预算支配（`cap.rs` 把它当预算余量的牺牲品）而不是由语义支配，两者同进退只是巧合。
区域渲染因此只读结构化 `MergeRegion`（`our_lines` / `base_lines` / `their_lines`），不读 `merged`。
回归：`ConflictView.test.tsx` 的 `trusts the backend region_mergeable field...`（wire 字段与 `kind`
相左时以字段为准）、`still renders regions... when merged is sacrificed by the payload cap`。

**空 blob 一律用 `--stdin`，不用 `/dev/null`**：`/dev/null` 是 POSIX 设备名，Windows 上不存在，
`git hash-object -t blob /dev/null` 会直接失败（而 backend-test 的 CI 矩阵含 windows-latest，shell 分支经
`ShellLocalTransport` 夹具在 CI 上真跑）。等价写法 = `run_git_with_stdin(&["hash-object","-t","blob","--stdin"],
work_dir, GitExecOptions::default(), b"")`（仓内先例：`transport/tests.rs`、`common/git/credential.rs`）。
**为何靠护栏而不是测试**：`/dev/null` 在 macOS / Linux 上行为完全正确，夹具测试在 POSIX 上永远绿 ——
只有静态判据（A5）能在写下当时拦住它。

**重命名映射惰化（`probe::needs_rename_maps`）**：映射来自 `diff -M <merge-base> <side>` 的**全仓
tree diff**，只对 rename 系冲突有意义。可跳过的判据很窄：**stage 1/2/3 全部落在同一路径**（常见 UU）——
祖先与两侧同路径即证明两侧都没重命名；且当 stage1 存在于路径 P 时，P 在 merge-base 就已存在
（`diff --name-status -M` 报 `M` 而非 `A`），git 不可能把任何文件配对成「重命名到 P」⇒「三侧同路径」与
「该路径是重命名目标」在 git 语义上**互斥**（实测）。任一侧缺失或 stage1 不在该路径 ⇒ 必须算映射，
否则静默失真：rename/rename（含双方重命名到**同一**目标：stage2+3 同路径、stage1 在源路径）会被误判成
`both_added`。判错的方向是「多跑一次 tree diff」而不是「分类错」—— 保守侧是有意的。回归：
`needs_rename_maps` 五条纯函数单测 + `lazy_rename_maps_do_not_change_classification_when_repo_has_renames`
（端到端：夹具先取证 `diff -M` 确实检出重命名，再断言惰性分支上的 UU 分类不变）。变异验证：判据恒
`false`（永远跳过）⇒ 2 条端到端 rename/rename 红；恒 `true`（永远算）⇒ 端到端全绿（证明惰化是纯优化）。

**两侧别解析的探针陷阱（回归钉子）**：`other_commit` 按 `MERGE_HEAD → CHERRY_PICK_HEAD → REVERT_HEAD`
顺序取「另一侧」。**不存在**的 ref 会让 `git rev-parse --verify --quiet` 以非零退出（`Err`），因此
shell 版必须对每个候选用 `if let Ok(..)` **继续探测下一个**；写成 `.ok()?` 会在第一个缺失的 ref 上
提前返回 `None`，于是 cherry-pick / revert（无 `MERGE_HEAD`）永远取不到另一侧 → 重命名映射为空 →
rename/rename 静默退化成 `modify_delete`（**仅 shell 路径**，两 transport 因此分叉）。回归：
`cherry_pick_rename_rename_stays_rename_rename_on_both_transports`。同样地，`ConflictSide.size`
两 transport 都必须报**原始字节数**：shell 版另调 `git cat-file -s <oid>` 取（`run_git` 只返回
lossy `String`，含非法 UTF-8 的 blob lossy 长度会膨胀，实测 `\x00\xff\x01` 侧 lossy=9 / 原始=7）。
回归：`non_utf8_binary_size_matches_across_transports` / `non_utf8_text_content_and_size_match_across_transports`。

**载荷封顶唯一实现 = `conflict::cap::cap_conflict_payload`**（红线 4，接线纪律与 §5b 的 `cap_diff_payload`
同）：唯一 wire 出口在 `operations/conflict.rs` 的派发缝末尾，`conflict/local.rs` / `conflict/shell.rs`
是**封顶上游的内部组装**（重复封顶会对已截断内容二次截断，且第三个 transport 还要各自记得 cap，
单一出口就没了）。分配序 = 三侧各得保底 → 余量按 ancestor/ours/theirs 先到先得 → 行边界截断 →
`merged` 最后分配（派生展示，超预算优先牺牲）。**回归**：
`three_sides_near_900kb_serialize_under_ipc_limit`（`serde_json::to_vec` ≤ 2MB 硬断言）、
`oversized_side_does_not_starve_the_others`（一栏 10MB 不得饿死另两栏）、`control_char_escaping_cannot_break_ipc_limit`。

**护栏 `check_conflict_read_contract`（A1–A6）**钉住这些不变量：A1 真值来源唯一（`conflict/**` 内
`<<<<<<<` 字面量只允许在 `regions.rs`）；A2 缺失 stage 不许归一（同目录 `unwrap_or_default()` 零命中）；
A3 唯一封顶（`operations/` 层返回 `ConflictStages` 的函数必须过 `cap_conflict_payload`）；A4 前端不解析
marker（`components/conflict/**` 内无 marker 字面量）；A5 跨平台中立（`conflict/**` 的**字符串字面量**内
无 `/dev/null`；只扫引号内串 —— 注释里解释「为何不用它」合法，否则护栏会逼人删掉恰好防止回潮的那段
文档）；A6 唯一构造点（传输实现不得自建 `ConflictStages { … }` 字面量，必须经 `probe::assemble_stages`；
判据先剥除返回类型位置 `-> ConflictStages {`（那是签名不是构造）再找字面量 —— 否则正确调用
`assemble_stages` 的新 transport 会被误报，而误报的结局是逼人放宽判据；也不能整行豁免，单行函数里
两者可共存。新 transport 文件**默认在射程内**，不需登记）。A1/A2/A5 均为**行级**判据，两类规避不在射程内
（拆字面量构造、跨行 raw string），已在护栏
docstring「已知边界」如实登记。本组判据**目标恒零、不配计数台账**，任一扫描集为空
即判 ERROR。领域术语定义见 [`docs/domain-model.md`](../../../docs/domain-model.md)「git 冲突读路径」小节。

**已知边界（R11，登记不修）**：`git diff -- <path>`（**不带 `HEAD`**）在冲突时输出 `--cc` 合并格式
`@@@ -1,5 -1,5 +1,9 @@@`（三个 `@`）。而 `parsers/diff.rs` 的 `parse_hunk_header` 只认
`strip_prefix("@@ ")`（两个 `@` 加空格）→ `starts_with("@@")` 为真但 parse 返回 `None`，
`if let Some(..)` **静默跳过**，后续行因 `hunks.last_mut()` 为 `None` 也全部丢弃 ⇒ **整段 hunk 消失**。
复现：

```bash
$ grep -n 'strip_prefix("@@ ")' src-tauri/src/common/git/parsers/diff.rs
139:    let rest = line.strip_prefix("@@ ")?;
```

当前生产路径带 `HEAD`（`git diff HEAD -- <path>`，不触发 `--cc`），故**本任务不修**；登记为已知边界，
防止下一个人「用 `git diff` 凑冲突」时踩中且无从察觉（`--cc` 的 `@@@` 会被静默丢弃，表现为「No changes」）。

### 5d. 冲突决议写回（Layer 2：三条原语 + stage 存在性分派）

冲突文件的**决议**（区域 Ours/Theirs/Both 或整文件二选一）经
`common/git/operations/conflict.rs::apply_conflict_resolution` + 命令 `resolve_conflict(workspace, file_path, resolution)`
落盘。真值仍是 index stages（**重读，不信前端行号**）。

**三条写回原语（按「要落盘什么」命名，不依赖哪侧是 ours）**：

| 原语 | 实现 | 覆盖的决议 |
| --- | --- | --- |
| `write_text(path, text)` | `file::services::write_file_content` + `operations::stage_files` | 区域 splice 产物（文本由我们算出） |
| `checkout_side(path, side)` | `git checkout --ours\|--theirs -- <path>` + `stage_files` | 采用存在侧（含 binary） |
| `delete_path(path)` | `git rm -- <path>` | 采用删除侧 |

**分派判据 = 该侧 stage 是否存在**（`ConflictStages::side_of(take).is_some()`），
**不是** `ConflictSide.content` 是否存在。这是本域最容易写错的一处：`content` 是**读 API 的解码视图** ——
binary 侧为 `None`（未解码）、超预算侧被截断。用 `content` 判会 ① 把 binary「采用对方」误判成删除侧
（**删掉文件**）、② 把截断文本写回工作区（**损坏文件**）。

**为什么整文件走 `checkout` 而不是「读 content 写回」**：

- `checkout --ours/--theirs` 从 index 的第 2/3 个 stage 拷**完整 blob**到工作区，字节保真（binary 无损、
  与 `cap_conflict_payload` 截断无关）；
- 它**单独不清 unmerged**（实测仍留 3 条 stage），必须跟一次 `git add -- <path>`；
- **对缺失 stage 调用会报 `does not have our/their version`**（实测，工作区不变）—— 所以删除侧绝不走它，
  而走 `delete_path`。这正是「分派按 stage 存在性」的由来。

**区域 splice 以服务端重算为准**：`splice_regions`（`conflict/regions.rs` 纯函数）按
`MergeRegion.merged_start/end` **逆序**替换（逆序保证前面区域的行偏移不影响后面下标）。`RegionTake::Both`
= 我方行 + 对方行按序拼接。

**区域决议是全函数**：`apply_conflict_resolution` 在 splice 前必须过 `validate_region_decisions` ——
`decisions` 的 id 集合与 `stages.regions` **恰好相等**（无未知 / 无缺失 / 无重复）。第一性原理：
`git add` 的语义是「该 path 已解决」，而含 marker 的文件不是已解决 —— 放行未知/缺失 id 再 `git add`
会把带 marker 的半截文件标成已解决（可被提交）。「分批决议」由**前端草稿累积**（逐个决策、一次提交）
实现，不是服务端写半截文件。未知 id = 前端视图陈旧（读 → apply 之间仓库变了）⇒ **显式拒绝**。
`Regions` 决议对非 `is_region_mergeable()` 的 kind（modify_delete / binary / rename_rename）**显式报错**
（不静默降级）；载荷 `truncated` 时区域 splice 也**显式报错**（半截 merged 下标不自洽）。

**rename/rename 决议 = 显式非目标**：三侧路径各不相同，单条 path 的决议无法闭合整组
（实测 `checkout --ours -- c.txt` + `add` 后 `unmerged` 仍剩 2 条）—— 后端对 `RenameRename` + `WholeFile`
报错，前端不对该 kind 渲染决议按钮。

**写后收口**：命令层调 `wait_status_fresh`（§10）；成功后该 path 退出 unmerged set，前端由
`git-status-snapshot` 事件驱动 `useConflictStages` 重拉 → 读命令 `Err` → `notConflicted`（**正常收敛**，
不是错误态）→ 回退普通 diff。收敛路径与「用户在终端手动 `git add`」同一条。

**rebase 语义（父任务 T4，登记不修）**：`--ours/--theirs` 在 rebase 下含义相反；本实现按 merge 语义。

**单测口径**（`conflict/tests.rs`）：删除侧四条分支逐条断言且 **porcelain 逐例不同**
（DU 选对方=`A  c.txt` / DU 选删除=空 / UD 选我方=空 / UD 选删除=`D  c.txt`）；binary 选对方 →
文件**仍存在**且字节 = stage 3（T18 变异钉子：把判据改成 `content.is_some()` 必红）；
rename/rename 与 binary/Regions → 报错；部分/未知 region id → 报错（T20 变异钉子：去掉
`validate_region_decisions` 调用必红）。

## 6. 测试要求

- `parse_decorate_refs`：branch/remote/tag/stash/HEAD 用例；`refs/synara/checkpoints` 被丢弃；
  `HEAD -> refs/synara/*` 被丢弃；空 decorate。
- `parse_stash_list`：selector/hash/message/branch/timestamp 解析；空输出。
- 集成：临时仓库含孤立 `refs/synara/checkpoints` 提交时，`get_commit_log`（HEAD）不包含该提交；
  decorate 含 tool refs 的提交其 `refs`/`refs_list` 不含 tool 项；stash list/files roundtrip。
- 缓存（`common/git/cache/` tests）：未变命中（fetch 仅一次）；文件修改/删除后重算；collapse 键隔离；
  **HEAD 位移（空 commit）与 index 变化后必须重算**（全输入指纹）。

## 7. 换行边界契约（git 归一化视图 vs 工作区字节）

**第一性原理**：Git 客户端同时面对两个内容视图——

| 视图 | 含义 | 确定性 |
|---|---|---|
| git 归一化视图 | blob / diff / status 输出 | 受 `text`/`core.autocrlf` 影响时统一 LF，平台无关、**确定** |
| 工作区物化字节 | 磁盘上的真实字节 | 由平台 + git 配置（Windows 默认 `autocrlf=true` 转 CRLF）+ 环境注入共同决定，**不确定** |

**规则**：

- **测试**：禁止对工作区换行做字节级精确断言（`read_to_string` + `assert_eq!(content, "...")` 在
  Windows CI 必挂，回归样例 `git_test::stash_apply_restores_changes_keeps_entry`）。测试仓库必须用
  确定性 builder：集成侧 `tests/unit/support.rs::TestRepo`、lib 侧 `operations.rs::init_repo`，
  双保险 = 仓库级 `core.autocrlf=false` + 提交 `.gitattributes * -text`（属性级钉死、随仓库走、
  抵抗全局配置与环境注入）。必须断言工作区字节时走行尾无关比较（`support::assert_content_eq` /
  `assert_worktree_eq`），或优先在 git 归一化视图（status/diff）上断言。
- **生产**：禁止向 git 调用注入 `-c core.autocrlf=...` 或强制换行语义——必须尊重用户仓库的换行
  设置。工作区字节按不透明平台数据处理（解析走 `.lines()` 等 CRLF 兼容路径，如
  `operations.rs::get_file_diff` 的 fallback）。
- **护栏**：`tools/guards/checks/check_worktree_byte_assertions.py` 检出「read_to_string 绑定变量被
  assert_eq! 字节级引用」模式，已接入 `pnpm lint` 与 CI（backend-check ubuntu）。

**生产审计（L4）**：`common/git/` 的工作区字节读点（shell 分支 `operations::maybe_add_untracked_hunk`
读未跟踪文件、untracked 行数统计、`local` 的行数 fallback 与 diff 行内容）全部 CRLF 兼容 —— 均走
`.lines()` 或显式 `trim_end_matches('\r')`。`common/git/` 的 diff 读取不再有「hunks/diff 为空 ⇒ 当新文件
读工作区字节」的伪造路径：`get_file_diff`（local git2 由差分引擎纳入 untracked；shell 由 `has_head`
定 HEAD 基线 + `git ls-files --others` 确认 untracked）与 `get_diff_for_files`（先 `ls-files --others`
过滤）都先确认文件确实未跟踪才读工作区字节（见 §5 三态契约）。
`transport.rs` 的 `write_all(stdin)` 写入 git 子进程 stdin（如 `git apply --stdin`），非工作区
字节。无任何生产 autocrlf 注入。回归测试：`git_test::file_diff_new_crlf_file_strips_carriage_returns`
（git2 分支）`operations::file_diff_shell_fallback_crlf_file_strips_carriage_returns`（shell 分支，
WSL/SSH）+ `parse_unified_diff_crlf_input_strips_carriage_returns`（解析器）。约定详见
`docs/ARCHITECTURE.md` 6.1。

## 8. 路径文本输出契约（C 转义 / `-z`）

**第一性原理**：git 的**文本**输出（`status --porcelain` / `ls-files` / `diff --numstat` /
`--name-status`）在 `core.quotePath` 默认开启时，对含非 ASCII / 特殊字符的路径做
**C 风格转义 + 整体加双引号**：

```
git ls-files --others --exclude-standard -- test/     ->  "test/\346\265\213\350\257\225.txt"
git ls-files --others --exclude-standard -z -- test/  ->  test/测试.txt        （-z 不转义）
```

未解码即**下游全线错位**：UI 显示乱码、按路径建索引不命中（stats 合并不上）、staging/diff 命令
拿到引号 + 转义的伪路径、目录展开拿它当 pathspec 找不到目录（2026-09-24 现场缺陷）。

**规则**：

- **文本输出一律在解析入口解码**：`parsers::quoting::unquote_git_path` 是**唯一**解码点，已接入
  `parse_status_line`（rename 两侧按 token 扫描 —— 引号内的名字本身可以含 ` -> `）、
  `parse_numstat_line`、`parse_numstat_with_status`。禁止在消费侧（建索引 / 拼命令 / 显示）
  各自处理转义形态。
- **能用 `-z` 就用 `-z`**：NUL 分隔且不做转义，天然免疫（`operations::get_untracked_files`、
  `status_worker::collapsed_probe` 的探测均走 `-z`）。用 `-z` 时**不要 `trim()`** —— 文件名可以
  合法地含首尾空格，只丢弃末尾 NUL 切出的空片段。
- **不要在调用点撒 `-c core.quotePath=false`**：要求所有调用点一个不漏，且无法处理**必须**转义的
  路径（含引号 / 控制字符）。
- **两侧形态必须一致**：`parse_numstat_with_status` 把 `--numstat` 与 `--name-status` 按路径合并，
  一侧解码一侧不解码会静默取不到 status（退化为默认 `M`）。

**已知残留**：rename 在 `--numstat`（`old => new`）与 `--name-status`（`R100\told\tnew`）的形态与
`status`（`old -> new`）不同，提交 / 暂存列表的 rename 行仍取不到新名（2026-09-24 记录）。

**回归测试**：`parsers::quoting::tests::*`（八进制 / 简单转义 / 半截引号 / 1–3 位八进制）、
`parsers::status::quoted_path_tests::*`（非 ASCII、折叠目录尾斜杠、名字含 ` -> ` 的 rename）、
`parsers::numstat::quoted_path_tests::*`、
`parsers::commit::stash_parse_tests::quoted_non_ascii_paths_are_decoded_and_still_merged`、
集成 `git_test::get_untracked_files_returns_raw_non_ascii_paths`。

**改共享解析层必须跑全量 `cargo test`**：只跑新增用例过滤（如 `--lib quoted_`）会漏掉既有契约 ——
首版实现把非引号 rename 也走了 token 扫描，打挂 4 条既有 rename 测试，全量测试才发现。

## 9. 只读 git 语义单点注入（`GIT_OPTIONAL_LOCKS=0`）

**契约**：一切只读 git 调用（status / rev-parse / ls-files 等）**不得刷新 `.git/index`**——
否则与 IDE / 用户 git 争 index 锁，实测挡住过用户 `git commit`（2026-09-24 缺陷）。

**单一事实源在执行层**，业务代码**禁止**再逐点补 opts / CLI 标志：

1. `core::exec` 的 `spawn_target()`（本地 facade 的 **argv 形态**唯一 spawn 入口）：`cmd == "git"`
   时自动补 `GIT_OPTIONAL_LOCKS=0`（`collect` / `run` / `spawn_with` / `collect_blocking*` 全覆盖）。
   script 形态（`collect_script` / `spawn_script`）不经此入口 —— 它的 `cmd` 是环境 shell
   （`sh` / `cmd`），永不为 `git`，本就不在默认环境表内；
2. `common/git/transport` 的 `run_git_opts` / `run_git_with_stdin` 共用 env 组装处：
   **三端（Local / WSL / SSH）同时生效**（env 经 `SpawnOptions` 由 executor 送达，见
   `backend/command-execution.md`）。

构造点：`common/executor/env_defaults.rs` 的命令默认环境表 + `with_default_env`（尊重调用方
显式覆盖）。**已全部退役的散落机制**（本不变量历史复发 4 次的完整清单，勿再重犯）：

1. 调用点漏传 opts（`operations/info.rs` / `worktree.rs`）；
2. `status_worker/worker.rs` 的 `--no-optional-locks` + 「老 git 回退」分支；
3. `operations/support.rs` 的 `readonly_opts()` / `READONLY_ENV` 逐点注入；
4. `status_worker/collapsed_probe.rs` 的第二处 `--no-optional-locks`。

**强制单一源（防复发）**：`tools/guards/checks/check_git_optional_locks_single_source.py` ——
`GIT_OPTIONAL_LOCKS` / `--no-optional-locks` / `optionalLocks` 字面量在整个
`src-tauri/{src,tests}` 的 `.rs` 中**只允许出现在一个文件**里（`common/executor/env_defaults.rs`
数据表 + 其单测），**注释里也不允许复述**（要说明请指向该文件）。删掉散落副本只是清今天，
护栏才能拦住明天；选“单文件唯一”而非“剔除注释后再匹配”，是为了不引入自写的 Rust
词法扫描器（持续维护 + 漏报面），且 `grep` 全仓只剩一处文件本身就是最好的可读性。

**验证方式（行为断言，非 mock）**：`git status` 前后 `stat .git/index` 的 mtime 严格相等——
`common/executor/env_defaults.rs::tests`、`transport/tests.rs::git_status_does_not_refresh_index`
与 `collect_blocking_git_status_does_not_refresh_index` 三条用例钉死；
写路径（stage/commit/stash/checkout）回归全绿证明 optional ≠ 必需。

**Wrong**：新增读命令时 `run_git(&args, wd)` 之外再手动拼 `--no-optional-locks` 或 opts env——
散落注入必然在下一处新增调用点被遗漏（info.rs / worktree.rs 两处缺口即前车之鉴）。
**Correct**：直接走 facade / transport 默认注入；发现读路径写 index 立即回来改注入点。

**已知边界（勿踩）**：facade 的注入键是 `opts.cmd == "git"` —— 若用 `sh -c "git …"` 包裹调用，
注入会**静默失效**。transport 已不再自拼 shell（统一走 `SpawnOptions` + executor，见
`backend/command-execution.md`）；新增本地 git 调用一律令 `cmd == "git"`，不要自行 shell 包裹。

**谁的 git 走哪条路**：Local 同步桥（`status_worker` / `collapsed_probe`）走 `core::exec` facade；
而 **WSL/SSH 的 git 一律走 `GitTransport`** —— facade 的默认 env 设在本地 `wsl.exe`/`ssh`
进程上、无法穿透到远端，经 facade 跑远程 git 会静默丢掉只读语义（除下方已知例外外，本仓**无**
此类调用；曾有唯一实例 `pr::checkout_pr`，因零调用方作为死代码删除）。

**已知例外（已评估，勿误改）**：`common/file/services/ignored_cache.rs::fetch_remote_ignored_paths`
在 WSL/SSH 上经 `core::exec` facade 跑
`git ls-files --others --ignored --exclude-standard --directory` 取被忽略路径集合。
它**不构成只读语义缺口**：§9 的实测表已钉死 `git ls-files --others` 不刷新 `.git/index`（非争用源）；
且该调用属文件树读取，经 `GitTransport` 反而把文件域耦合到 git 传输层。
若未来把 `ls-files` 换成会写 index 的命令，必须改走 transport。

## 10. 写后 status 快照新鲜度契约（poke-and-wait）

**背景**：`snapshot()` 是 G2 D2 读接口（`get_worktree_changed_files`）的唯一数据源，而 status
worker 只在被信号触发时重算。discard / stage / commit 等 IPC 直接跑 git 命令改工作区，**不走
watcher**——不主动通知，快照停留在写前状态，读接口把陈旧快照当权威数据返回（「操作成功但
列表要手动刷新才更新」的根因）。

**契约**：任何经 IPC 的 git **写命令成功后**必须调用 `wait_status_fresh`（定义在
`git/services/status.rs`，命令层只调用 —— 红线 6）：

- 链路：命令层 → `run_blocking`（Condvar 等待是阻塞原语，**禁止**在 async 线程直呼）→
  `WatcherManager::poke_status_worker_and_wait(&WorkspaceRef, RECALC_WAIT_TIMEOUT)` →
  `GitStatusWorker::check_and_wait`。**契约主键是Workspace（`WorkspaceRef`），不是 project**
  （见 §12）：在 worktree 里 stage 却戳主仓的 worker，主仓 porcelain 一字未变 → 闸门判定
  「无变化」→ 什么都不更新，正是「操作成功但列表要手动刷新」的形态；
- 有界等待（1.5s 上限）：返回 `true` = 一轮**晚于写入启动**的重算已落地（emit 已冲刷，读接口
  拿到写后快照）；`false` = 超时 / 非 git 项目——由 `git-status-snapshot` 事件推送最终收敛；
- worker 侧以 **started/completed 进度对**判定「空闲」：早于写入启动的在飞迭代不可信，只等
  「采样时刻空闲之后启动」的新迭代。无变化不 emit 的迭代**必须照常推进 completed**，否则
  `check_and_wait` 会把「无变化重算」永远等成超时（实现时踩过的坑）。

**Wrong**：写命令成功后只 `worker.check()`（非阻塞投递）就返回——前端立即刷新仍读到写前快照。
**Correct**：`wait_status_fresh` 有界等待落地后再返回命令。

**判据的覆盖面是全称命题，不是清单**：契约写的是「**任何**改变 `f(HEAD, index, workdir)` 的
写命令」，因此除 stage / unstage / discard / commit 之外，`cherry_pick`、`revert`、
`checkout_branch` / `create_and_switch_branch` / `checkout_detached` / `rename_branch`、
`stash_apply` / `stash_pop`、`pull*` 同样要收口；命令只接受 `project_id` 时走
`wait_main_status_fresh`（被写入的单元必然是主仓单元），已带 `worktree_path` 的命令直接戳解析出的
那个 `WorkspaceRef`。**不**收口的操作必须进护栏的显式台账并写清理由（`push` / `fetch` 只动 remote-tracking、
`create_branch` / `delete_branch` 不触碰 HEAD 与工作树、`create_tag` 不进 status、`stash_drop` 不改工作树）。`push_branch` / `push_branch_with_credentials` 同 `push` 只上传对象、本地 HEAD/index/workdir 不变，进同一显式台账（`NO_STATUS_IMPACT_OPERATIONS`），不收口。

**merge/rebase 分支操作例外（2026-12-16 分支右键菜单）**：`merge_branch` / `rebase_branch` 改变 HEAD/index/工作区，但失败（冲突）时同样必须先 `wait_status_fresh` 再上抛错误——与「成功后收口」不同，冲突时仓库处于 merge/rebase 进行态，快照必须先收敛到冲突态前端才能呈现冲突文件（先报错后收口会让用户看到写前快照）。命令层形态：`let result = operations::…().await; wait_status_fresh(…).await; result.map_err(AppError::from)`。

**单元生命周期**：`remove_worktree` / `rename_worktree` 除收口外还必须 `release_workspace`
（释放该单元的挂载）。目录已不存在却留着挂载 = 线程与句柄白占 + 一份永不更新的快照继续被当权威
数据渲染（I1-b）。**释放用的 `WorkspaceRef` 要在破坏性操作之前解析**：目录消失后 canonicalize 只能退回
词法归一，在符号链接根上（macOS `/var` ↔ `/private/var`）会算出与挂载时不同的 key，于是释放请求
打在不存在的挂载上、真正的挂载继续泄漏。

**为什么用静态护栏而不是单测**：命令层需要 `State<AppStateWrapper>` 才能执行，`cargo test` 造不出
那个组合根。接线因此由 `tools/guards/checks/check_workspace_identity.py` 的「写命令必须收口」判据
钉住（扫描 `git/commands/`，改变 status 的 operation 后必须出现三个收口函数之一）。

**删除单元还得先拆它的 live sessions**（2026-11-23）：`remove_worktree` 只删树，**不**结束/摘除
该单元的会话 —— 删完条目仍指向一个已不存在的路径（活进程还在那棵已删除的树里跑，持久化行下次启动
原样复活）。因此调用方必须在 `remove_worktree` **之前**先 `app::session_lifecycle::delete_unit_sessions`
（唯一实现：前端 `features/live-sessions` 的 `deleteUnitSessions`，顺序 = 关 tab 空间 → 拆条目 → 删树）。
**`rename_worktree` 反过来：树先到位，再搬会话**（2026-11-23 二轮修订）：路径就是单元身份的尾段，
改名后旧 key 的条目与 tab 空间都再也挂不上任何一行（侧栏按 key 等值分组），但用户要的是
「改名后 agent 继续跑」—— 因此 `rename_worktree` **之后**调
`app::unit_rename::move_unit`（组合根：`Registry::move_unit` 把 `project_id` / `worktree_path`
改写成新地址，同时 `TeamManager::retarget_workspace` 把团队的 `workspace_worktree` 一并改指；
返回后端铸造的身份串），前端再 `moveWorkspaceTabs` 把 tab 空间与终端缓存换到新 key；
迁移失败则按删除口径收尾，绝不留旧 key 的孤儿。
这层编排刻意**不**塞进 `remove_worktree` / `rename_worktree` 命令体：那会让 git 命令依赖
live-sessions / 终端 / chat 三个域，而 `check_workspace_identity` 的写命令判据也只扫 `git/commands/`
—— 把命令搬走等于让这道门静默失效。

**测试**：`check_and_wait_confirms_recalc_landed_after_write`（等待返回时 emit 已冲刷）、
`check_and_wait_returns_true_without_emit_when_unchanged`（无变化不误判超时）、
`poke_status_worker_and_wait_confirms_fresh_snapshot_after_write`（manager 级快照已更新）、
`poke_after_unit_switch_recomputes_the_unit_that_was_written`（**按单元**戳：切换视图后 poke 打
在被写入的那个单元上，未挂载单元 poke 必须返回 false）、`check_and_wait_zero_deadline_times_out`（超时路径）；
前端 `WorktreeList.test.tsx`（删除/改名单元后槽位作废 + 激活态收口，且命令失败时不作废）。

## 11. GitExecError 携带 exit_code：禁止 stderr 嗅探判定行为分支

**契约**：需要按 git 失败原因分流时，优先用**确定性信号**（exit code、结构化字段），
stderr 文本匹配只允许用于「错误分类展示」（`classify_stderr` → Auth/Network 等 UI 分流），
**不得作为行为分支的依据**——文本随 git 版本 / 语言环境漂移，误匹配会把真实错误吞成兜底成功。

范例：unstage 兜底（discard.rs）——`git reset` 失败后用
`rev-parse --verify --quiet HEAD` 的 **exit 1**（git `die_no_single_rev`：`--quiet` 走 1、
报错版走 128）判定 unborn 分支，才走 `rm --cached`；HEAD 存在时一律传播真实错误。
回归钉子：`discard_paths_should_not_trust_stderr_sniff_when_head_exists`（stderr 偏说
"unknown revision" 而 HEAD 实际存在时，兜底不得触发）。

## 12. Workspace身份（WorkspaceRef）与 status 生产者单源

> 术语：`WorkspaceRef` / `CheckoutPath` 是 `workspace.checkout`（`Workspace` 的 git 属性）的身份与路径值对象。
> 领域分层定义见 [`docs/domain-model.md`](../../../docs/domain-model.md)（唯一定义处，本文不复述）。

**第一性原理**：`git status = f(HEAD, index, workdir)`，而 linked worktree 的这三者**全都
独立**（只共享 object DB）。所以一个 project 在 git 语义下是 `1 + N` 个Workspace，不是 1 个。
以 `project_id` 为身份的一切设计都会在同一处必然出错：worktree 视图没有权威生产者（列表不
更新、要靠手动刷新）、与主仓共用一个槽（串 main 内容）。2026-09 的重构把身份补到真实粒度，
并**删除**了为此而存在的第二实现，而不是在旁边加分支。

**身份**：`common/git/workspace_ref.rs` 的 `WorkspaceRef{project_id, project_root, worktree}`，
`key()` = `"{project_id}\u0000{identity(worktree path)}"`（主仓 `worktree = None` ⇒ key 以
NUL 结尾）。选 NUL 做分隔符是因为它是 POSIX 路径里唯一不可能出现的字符 —— 分隔符可证无歧义，
`parse_key` 因此是单射。路径身份的唯一入口是
`common/git/checkout_path.rs` 的 `CheckoutPath::resolve`（红线 8 / 12；见下方「身份字母表」）。
前端 `shared/utils/workspaceRef.ts` 与之同形，两侧靠
golden 测试钉住（`golden_key_format_matches_frontend_contract` ↔ `workspaceRef.test.ts`）——
「同一 key 两处各自实现」一定会漂移，这是唯一防线。
`WorkspaceRef` 刻意**不**携带 `ExecTarget`：后者不实现 `Hash/PartialEq`，且目标是**连接**属性不是
**身份**属性（同一单元在 Local/WSL 下是同一个 git Workspace）。

**生产者**：一个单元一套资源（worker + **一条**文件监听流），
`WatcherManager` 的 `watchers` / `snapshots` 主键一律 `WorkspaceRef::key()`。

> **git 元数据监听的流数与平台相关（2026-10）**：macOS 后端是 `SubtreeExclusion`，递归订阅
> 整个 root 且 `.git` **不在** exclusion 列表（`WatchManifest::compute` 跳过它、不放进
> `ignored_roots`）⇒ `.git` 事件已送达主 watcher，`git_meta` 监听**并入同一条流**
> （`manager/git_meta_merge.rs::decide`，回调层在 hard-noise 丢弃之前分类）。
> Linux 是 `SelectiveRegistration`，逐**可见**目录注册且 `.git` 不在其中 ⇒ 主 watcher 拿不到
> `.git` 事件，**必须保留独立流**。故：**macOS 1 条流，Linux 2 条**。
> 回滚开关 `NEEKO_DISABLE_GIT_META_MERGE`（仅回退合并，不影响物理排除）。
> 合并的四个前置条件（递归后端 / gitdir 在订阅根下 / `.git` 未被排除 / 未设开关）
> 见该函数文档 —— 其中「gitdir 在订阅根下」是 linked worktree 不被合并的原因，
> 误判会让该单元 HEAD/index/refs 变化永久丢失。

- push 生产者 = 挂载中的 `GitStatusWorker`；pull 生产者 = `record_pull`（WSL / SSH /
  未挂载单元，例如侧栏要为每个 worktree 取计数）。两者产出同一种 `GitStatusSnapshot`、
  进同一张表（`manager/store.rs::StatusStore`）。
- **`version` 由登记表统一盖章**（`StatusStore::upsert`）：号源必须只有一个。生产者自带序号
  （worker 私有计数器从 1 起算、pull 另按 `prev+1`）交错后必然出现平手或回退，而前端按
  version 做单元内乱序闸门 —— 被丢弃的那一次恰恰是「数据已经新了、界面还留着旧的」。
  事件载荷与登记数据因此同源同号。
- **号段与数据同表同生命周期（C1 起）**：取号来自 `StatusStore.version_floors`（每单元最高
  水位），它与条目在**同一个临界区**里推进，但条目被容量淘汰（`MAX_ENTRIES`）时**水位保留** ——
  「淘汰 → 重算」产出的第一份快照必须仍大于前端手里那份 version。
  反例（2026-09-29 真 app 手测日志暴露，13 次推送全是 `v1`）：号段随数据一起归零时，
  「切走 → 释放 → 切回」后 worker 的第一份快照永远是 `v1`，而前端槽位里可能还留着切走前的
  `v3`（**切项目**这条路上没人作废它，`invalidateStatus` 只在 worktree 切换时发），
  `version <= prev` 于是把这份**更新**的数据判成旧的丢掉 —— 界面继续显示离开时的旧快照，
  正是 issue #2「要手动刷新才恢复」的形态。
  **号段不再需要「活得比数据久」的特殊处理**：释放（`release_one` / `reconcile_mounted` /
  `unwatch`）现在**既不作废数据、也不动号段**（见下一条）。
  **`unwatch_project` 同样不得清号段**（2026-11-05 现场回归）：它不只服务「项目被移除」——
  `set_active_project` **每次切项目**都会调它一次。号段一归零，切回后新挂载的 worker 从 `v1`
  起号，而前端槽位里还留着切走前的 `vN`，`applyStatus` 的 `version <= prev` 会把**每一份**
  新快照都判成旧的丢掉 ⇒ 面板永久停在切走前那份数据上（实测症状：文件已提交却仍在 Changes
  列表里）。不变量表述：**任何释放 / 淘汰路径都不得使某 key 的下一次号 ≤ 它曾给出过的最大号**；
  回归 `forget_project_clears_data_but_keeps_version_floors`、
  `remount_after_unwatch_project_keeps_the_version_climbing`。
- **释放不作废数据（C1）**：`unwatch` / `release_except` 只释放**资源**（watcher / worker /
  线程），登记表里的权威快照保留。理由：资源状态不是数据可信度的代理 —— 旧实现把「未挂载」
  当成「无权威数据」，导致读路径只能按 `is_watched` 分支，进而**非激活单元永远没有可显示的
  数据**（「有的项目 git status 完全无法显示」）。可信度由 `computed_at` + `dirty` 判定：
  超过 `STALE_AFTER`（3s）或有脏位就重算，与挂载状态无关。
  「未知」的精确定义因此变成「登记表里没有该 key」（从未算过 / 被容量淘汰 / 项目移除）。
- **新鲜度闸栏取代旧的「pull 不得覆盖挂载中单元」（C1）**：判据从**资源状态**（是否挂载）
  换成**事实**（时间）：`record_pull(snapshot, computed_from)` 只在一轮重算**开始之后没有
  更新的登记落地**时才被采纳，否则丢弃并回读登记表那一份。晚到的 pull 仍然不能覆盖更新的
  push（原竞态不变），但「挂载中的单元永远拒写 pull」这条副产品消失了 —— 那正是冷窗口只能
  报 `NotFound("not available yet")` 的原因。

> **已反转的用户决策 D-B（2026-11-04，子任务 C2 落地）** —— **不要把「至多一套挂载」当回归改回去。**
>
> 旧决策：每项目同时**至多一套**挂载资源（旧 `mount_only` = 释放除目标外的全部挂载 + 挂载目标）。
> 反转理由（第一性原理）：它把**资源稀缺**写进了**数据契约**。UI 契约是「任何 workspace 都能
> 显示」，后端能力是「1 个」，两者不一致 ⇒ 必然产出「不显示」与「互踢」两个症状。现场证据
> （`~/.neeko/neeko.log` 2026-11-04）：同一项目的主仓与 linked worktree 每 1.5–11.6s 互踢一次，
> 每轮代价是 `GitStatusWorker` 线程销毁重建 + 全树 `WatchManifest::compute` + FSEvents 流重建 +
> `git status` 重跑；挂载存活期常短于一次重算 ⇒ 快照刚产出就被释放。
>
> 现在是：**可见集合里的每个单元都可以同时挂载**（`WatcherManager::reconcile_mounted`：挂载声明
> 集合、**释放声明外**的已挂载单元），互斥槽位不存在 ⇒ 互踢在结构上不可能；而「离热即释放」让
> 挂载集合有收敛方向（C4 收口了 C2 的只增不减）。稀缺只允许落在**调度顺序**上（C3 的
> `RecomputeScheduler`：Hot / Warm / Cold + 有界并发）。
> 对应设计稿红线 16「资源稀缺 ⊥ 可观测集合」与红线 17「禁止影子副本」。
>
> **与父任务删除台账的偏差（有意，登记在此）**：
>
> | 台账项 | 决定 | 理由 |
> | --- | --- | --- |
> | D3 `mount_tickets` / `MountTicket` / `revoke_ticket_if` | **保留** | 删除前提是「释放不再存在」，但 `unwatch`（worktree 被删 / 项目移除）仍在 ⇒ 晚到推送仍可能写回已不存在的单元。票号是该问题最省的答案（比设计新机制便宜）。回归：`push_after_release_with_stale_ticket_is_rejected` |
> | D5 `mount_lock` | **保留并改名 `watch_lock`** | 它原本承担两件事：①「释放 + 挂载成对原子」—— 随排他消失；② `watch()` 的 check-then-insert 原子性 —— **仍在**（删掉会重开「同单元两套监听」，见 `concurrency-guidelines.md` 契约 3） |
> | D4 `version_floors` | 已在 C1 并入 `StatusStore` | 不再是独立并发状态 |
> | D10 `supports_push_producer` 双路径分叉 | **本任务不改** | PRD R2 未列。它承载的是「该连接形态能不能有本地 notify」这一**事实**，不是排他性；把远端单元强行并进挂载路径只会得到一套监听不到远端工作区的资源 |
>
> D6（`unwatch` / `unwatch_project` 改「从可见集合移除 + 标冷」）**不在 C2 范围**：本任务明确保留
> 「单元消失即释放」（C2 PRD 的 AC4），改它是另一件事（会让已删除单元的资源长期常驻）。

**挂载入口（C4 起是声明式 reconcile，已被护栏钉住）**：`WatcherManager::reconcile_mounted(units, keep)`
在一个临界区（`watch_lock`）内完成「挂载 `units` 里未挂载的单元 + 释放已挂载但不在 `keep` 里的
单元」，返回 `(created, released)`。它替代了 C2 的 `ensure_mounted`（只增不减 —— 那个形态已在
C4 删除）与更早的 `mount_only`（释放除目标外的全部挂载 + 挂载目标）。
生产代码里 `WatcherManager::watch` 的调用点由护栏第 5 类判据限定（管理器自身与
`git/services/status.rs` 之外一律违规；实测破过一次：`app/boot.rs` 启动恢复与 `set_active_project`
各按项目预挂主仓单元 ⇒ 每次启动两个发起点、日志报 `already watched`）。

命令面与结局（serde tag = `state`）：

| 命令 | 载荷 | 语义 |
| --- | --- | --- |
| `set_visible_workspaces(workspaces)` | `Vec<WorkspaceActivationEntry>`（`ready` / `pending` / `failed`） | **声明式 reconcile**（C4）：逐单元给结局 + **释放集合外已挂载的单元**，一个坏项目只让自己那项 `failed` |

单元素命令 `set_active_workspace` 与 `activate()` 已在 C4 删除（前端只发可见集合，`ready`/`pending`
的两态载荷随之退场）。`WorkspaceActivation` 保留为 `activate_many` 的内部逐单元结局。

`pending` = 挂载已成立、首轮重算在途（**冷窗口不是错误**，由 `git-status-snapshot` 推送与读路径
收敛；错误空间只留解析失败 / 非 git 库 / pull 失败）。pull 分支（WSL / SSH）恒 `ready`。有界等待
（`RECALC_WAIT_TIMEOUT`）只是延迟优化，不是正确性判据（2026-10 CI 事故：慢机上超时曾被当成错误）。
前端唯一发起点是 `app/hooks/useVisibleWorkspaces.ts`（一个 effect、一次声明、去重判据是
`WorkspaceKey` 排序后的字符串签名）；用户动作（点 worktree、切回主仓）只写激活态，不直接发命令。
前端**不持有**「我请求过谁 / 后端挂了谁」的记账 —— 那是后端资源状态的影子副本（红线 17），
重试环与 `requestedIntent` 一并在 C4 删除。

**服务层只依赖端口（依赖倒置，已被护栏钉住）**：`activate_many()` 收
`Arc<dyn WatcherEventSink>`，不接收 `tauri::AppHandle`、也不自己 `new AppHandleSink` ——
交付适配器的构造留在命令边界（`git/commands/query.rs`）。这样服务层可用测试替身
（`CollectingSink`）驱动：`status.rs` 的编排测试（注入 sink + 隔离 `AppStateWrapper` + tempdir
真实 git 仓）覆盖「Local 走挂载 + 首份快照经端口投递」、「同一批声明两个单元 ⇒ 两个都在」、
「集合收缩 ⇒ 差集内单元被释放且登记表数据保留」与「批量入口逐单元隔离失败」。护栏 `check_service_no_delivery_dep` 钉住 `git/services/**` 不得出现
`tauri::` / `AppHandle` / `AppHandleSink`（注释除外）。

**远端 pull 分支已有代码级测试**（AC13 的代码层闭合）：`pull_outcome(…, &ExecTarget::Local)` 用
**本地 transport** 驱动同一条 pull 编排（现算 + 不挂载 + 不产生 watcher 事件），无需真机、也
无需假 transport；分类判据（`supports_push_producer`）由 `only_local_targets_get_a_push_producer`
单独钉住，两者合起来覆盖整条远端分支。判据：
`pull_branch_computes_without_mounting_or_releasing_other_units`、
`batch_activation_mounts_every_unit_and_isolates_failures` 与
`read_workspace_status_of_an_unmounted_unit_computes_and_records`；真机验证降级为确认。

**实现时踩过的顺序坑**：`watch()` 里「作废切走前快照」那句必须在 `worker.check()` **之前**。
留在函数尾部时，worker 线程可以在 `watch()` 返回前就插入首个快照，随后那句把它删掉 ——
表现为「已挂载却读不到权威数据」，且只在首轮落地够快时复现（`linked_worktree_edit_pushes_
versioned_snapshot_without_manual_poke` 就是为钉这条顺序而写红的）。

**未挂载 = 未知，不是「无变更」**：`snapshot()` 返回 `None` 时读接口必须失败让前端渲染空态，
不得退化成空列表 —— 把「没有生产者」说成「没有改动」是伪造事实。

**身份字母表（identity）与执行形态（exec）是同一个值的两个渲染**（2026-10-01 起）：唯一入口
`common/git/checkout_path.rs::CheckoutPath::resolve`，且**只在后端**。前端持有/持久化的 worktree 路径
必须全部来自后端回传（`git worktree list` 条目、快照的 `worktree_path`、
`canonical_worktree_path` 命令），且它拿到的是 **identity** 渲染。

| 渲染 | 字母表 | 消费者 |
| --- | --- | --- |
| `identity()` | **平台无关**：`/` 分隔、无 `\\?\`/`\\.\` 前缀、盘符 ASCII 大写、UNC → `//server/share/…`、无尾分隔符 | `WorkspaceRef::key()` / `worktree_path()`、IPC `Worktree.path`、watcher·diff·status 槽位、前端 `WorkspaceKey` |
| `exec()` | **宿主形态**（存在 → `fs::canonicalize` 原样，Windows 含 `\\?\`；不存在 → 调用者拼写） | git argv、`std::fs`、notify 根、`strip_prefix`、gitignore `same_root`、缓存键前缀、file 域命令（`resolve_workspace_target` → `WorkspaceRef::root()`） |

不变量（φ 的判据，违反即同一单元裂成两个 key → 侧栏数据空白 / 激活态反复回落主仓）：

- **I1 写法无关**：`p`、`p/`、`p/./`、符号链接形态 → 同一 identity（Local 存在时 canonicalize）；
- **I2 区分性**：不同对象 → 不同 identity（**不**做大小写折叠、**不**做 Unicode 归一 ——
  在大小写敏感文件系统上折叠会把两个对象并成一个）；
- **I3 时刻无关**：`git worktree add` / `move` 的目标**尚不存在**时，identity = 
  `canonicalize(最深已存在祖先) ⊕ 尾分量` —— 不锚定就会「创建前 `\\?\…\new-wt` / 创建后
  另一个串」，这正是 Windows CI 上 `worktree_nonexistent_path_is_lexically_normalized` 暴露的形态。
  `exec` 在此时保持调用者拼写（那正是将要被创建的字节），两个渲染因此**允许不同**。
- **I4 比较不得借宿主 `Path`**：身份串的分隔符**只有** `/`，而 `Path::starts_with` /
  `components` 走**宿主**语义 —— Windows 上 `\` 也是分隔符，于是 `PathAlphabet::Posix` 的
  远端路径 `/p\x` 被当成 `/p/x` 认领进 `/p` 单元（同一批会话在 Windows 与 macOS 上归属不同）。
  归属判定 `common/git/unit_scope.rs::contains` 因此手写分量比较：分量边界 ⇒ `/proj` 不含
  `/proj-other`，驱动器根 `C:/` 保留尾斜杠仍认领 `C:/proj` 而不认领 `C:foo`。
  回归：`backslash_is_not_a_separator_in_the_identity_alphabet` /
  `remote_paths_use_posix_letters`（Windows CI 是唯一判据）。机器判据：
  `check_identity_no_host_path` + `ledger/identity_host_path.json`（登记「身份比较/渲染」
  模块，禁止其中出现 `std::path` / `std::fs`；`CheckoutPath::resolve` 这类铸造点不登记 ——
  它是宿主语义的合法归属地）。
- **非目标**：Unicode NFD/NFC 归一、大小写不敏感文件系统上输入大小写的折叠、
  `\\?\Volume{GUID}` 形态（原样保留）。

**项目范围（`ProjectScope`，2026-11-11）**：`UnitScope` 回答「这条路径属于哪个**单元**」（最深根
胜出），`common/git/project_scope.rs::ProjectScope` 回答「属不属于这个**项目**」（任一注册根包含
即是）。两个字段刻意分开：

| 字段 | 形态 | 用途 |
| --- | --- | --- |
| `roots()` | **登记时的原始串**（项目根 / `git worktree list` / 团队记录过的 `workspace_worktree`） | 发现期：CLI 把 cwd 编码成目录名，编码输入必须逐字等于进程 cwd（canonicalize 会让 macOS `/var` ↔ `/private/var` 的编码名对不上） |
| `owns(cwd)` | 身份渲染（`PathAlphabet`）+ `deepest_root`（与 `UnitScope` 同一规则体） | 归属期：History / 搜索 |

构造时额外收每个根的 **canonical 形态**作为身份（只多几条身份串，不改变 `roots()`）：
会话 cwd 由各 CLI 自己记录，两侧写法不一致时归属仍成立；代价只在构造期付一次，不在每个会话上做 fs。
它是 `conversation` 域的项目级范围来源，取代了 `matches_project_path`（已删除 —— 不要再复活第二套
归属判据）。

平台差异（verbatim 剥除、盘符规范化、UNC 渲染）在 `platform/path_identity/`（红线 10）：
规则体是纯字符串函数（三端编译、三端测试），平台差异只体现在**选择**上；远端路径走
`posix_render`，与宿主平台无关。

三个实测踩过的形态陷阱：
- session 恢复：旧 session 里可能是 `/tmp` 这类符号链接形态，而清单是 `/private/tmp`，
  两侧不同形 ⇒ 存活校验把刚恢复的 worktree 立刻判没，挂载在 main ↔ worktree 反复翻。
  解法是恢复流程先请后端归一（`canonical_worktree_path` 命令）再比清单；
- 破坏性操作（`remove_worktree` / `rename_worktree`）要释放的单元身份必须在**操作之前**解析，
  目录消失后归一只剩祖先锚定形态，算出的 key 与挂载时的 key 不同，释放会打空；
- **远端路径不得进宿主路径语义**：`CheckoutPath::resolve` 按 `ExecTarget` 分叉 ——
  Local 走宿主语义（`exists` / `canonicalize`），WSL / SSH 走**纯字符串**
  `posix_render`。`std::path` 的分隔符是**宿主** OS 的属性，而这条路径的消费者是
  **远端 Linux**：Windows 宿主上 `Path::components("/home/u/p")` push 回来变成 `\home\u\p`，
  两层后果 —— ① 身份分叉：同一远端单元在 Windows 与 macOS 上算出两个 key；
  ② 命令参数失效：WSL 执行器是 `cd <dir> && exec …`（`common/executor/wsl.rs`），
  `cd \home\u\p` 必失败 ⇒ Windows 宿主上 WSL/SSH 项目的 changes 直接瘫痪。
  判据因此必须与宿主 OS 无关（纯字符串断言，不硬编码宿主绝对路径 —— 红线 13）：
  `remote_identity_is_posix_and_host_independent`（SSH / WSL 两个 target，
  POSIX 形态不被改写、`.` 与尾分隔符收敛、相对性保留、根不塌成空串）。

**判死只能有一个点**：「激活单元是否还存在」由前端的 canonical 清单校验（`useAppShellData`）
单点判定。挂载发起点若在 IPC 失败时也回落主仓，就构成第二个判死点 —— 冷启动首轮快照超时是
正常现象（快照由 worker 异步产出），两点互判会让挂载抖动。挂载失败的正确语义是：**保留激活
意图、槽位置为未知、放开同意图的重发门闸**。

**挂载是「声明式 reconcile」，不是「替换」也不是「只增」**（C4）：`activate_many` 把本轮的 Local
单元交 `WatcherManager::reconcile_mounted(units, keep)` —— 一次临界区、一条
`[Watcher] reconcile mounted N units (new: X, released: Y)` 日志：

- `keep` = 本批**解析成功且是 git 库**的全部单元（含远端 `Pull` 单元）。远端单元从不挂载，
  但它在 `keep` 里 —— 若把 `keep` 缩成「可挂载的那批」，切到一个远端项目就会把本地单元的挂载
  全部拆掉；
- 集合内的单元未挂载则挂载（已挂载者不重建）；**集合外已挂载的单元被释放**（`release_one`，
  保留登记表数据 —— 见「释放不作废数据」）。差集与挂载**同临界区**：先算差集再释放会被并发
  挂载插队，把刚被别的调用点挂上的单元误杀；
- 这条是 C2 遗留缺口（那版挂载入口只增不减 ⇒ 会话内访问过的每个单元永久占一套 watcher +
  worker + FSEvents 流）的收口点。**它仍不是互踢**：声明式真值的差集与挂载同批发生，不是
  「挂一个就踢一个」的竞争。

另一条释放路径是**单元消失**：`unwatch`（worktree 被删）/ `unwatch_project`（项目移除，二者都
保留登记表数据）。命令层仍不按项目预挂主仓单元。

`watch_lock` 保留的职责是 `watch()` 的 **check-then-insert 原子性** + reconcile 的
「差集 + 挂载 + 释放」原子性：`watch()` 的「已注册则告警返回」与末尾 `insert` 不在同一临界区，
两个并发 `reconcile_mounted` 会各建一套监听（事件翻倍 + 线程泄漏 + 同一变更推两份快照）。**不变量属于资源所有者**：调用方不需要记得任何顺序。
每单元的释放原语只有 `release_one` 一个。

**退役清单**（不得回潮，护栏 `tools/guards/checks/check_workspace_identity.py` 按符号钉）：
**排他挂载**（旧 `mount_only` / `release_except` / `release_except_inner` —— `rg` 在 `src-tauri/src`
里必须零命中，C2 PRD 的 AC3）、libgit2 第二 status 引擎（`get_worktree_changed_files` / `get_changed_files_from_repo`）、
`version: 0` 无语义载荷、`resolve_validated_work_dir`（校验时 canonicalize、返回时丢弃）、
跨 worktree 补挂广播（`rearm_worktrees_if_needed` / `resolve_worktree_roots` /
`WorktreeMetaChanged` / `has_worktrees`）、前端 `applyGitStatus` / `versionGateAccepts` /
`allowEqual` / `mergeGitInfoForStore` / `workspaceStore` 全局镜像字段、后端单串归一入口
`path_guard::canonicalize_worktree_path`（一个返回值同时当身份与宿主路径 —— 见上方「身份字母表」）。

**测试**：`workspace_ref.rs`（key 形态 / parse 单射 / 身份一致性 / **创建前后同 key**）、
`common/git/checkout_path.rs`（**I1 写法无关 / I3 时刻无关 / 两个渲染同对象 / 远端形态与宿主 OS 无关**）、
`platform/path_identity/rules.rs`（Windows 形态渲染纯字符串用例，三端运行）、
`path_guard`（`..` / NUL / 非 UTF-8 拒绝）、`manager/lifecycle_tests.rs`（两单元独立槽、
poke 打对单元、编辑即推送、未挂载兄弟单元零泄漏、pull 不覆盖 push、unwatch/unwatch_project
收口、**一批声明两个单元 ⇒ 两个都在且各建一套**（`declaring_two_units_in_one_batch_mounts_both`）、
**声明收缩 ⇒ 差集内单元被释放且登记表数据保留**
（`reconcile_releases_undeclared_units_and_keeps_declared_ones`）、
**并发声明同一集合 ⇒ 每个单元各挂一套、谁也释放不了谁**
（`concurrent_declaration_of_the_same_set_mounts_every_unit_once`）、
**并发挂载同单元 ⇒ 只建一套 watcher**、**反复切换 20 次挂载集合恒等于声明**（无累积）
（`repeated_switches_keep_only_the_declared_unit`）。

## 13. 长操作超时策略与 Console 可见性（push / fetch / pull / commit / worktree）

**判据**：墙钟超时的正当用途是防「卡死」，而 push / fetch / pull / commit 的耗时由
pre-push/pre-commit hook 与网络决定、**没有上界**（pre-push 在本仓是分钟级：三套测试 + 全目标静态检查）。
用墙钟兜它们必然把「正常慢」误判成失败 —— 2026-10-01 事故：push 的 hook 约 3 分钟，
应用 30s 上限先弹失败，而 git 进程并未被终止（超时只停止等待），远端状态未知。
对齐 VS Code 的模型：**无墙钟 + 可取消 + 进度可见**（clone 早已是这条路线：
`clone.rs` 的 "No timeout by design"）。

- 单一判据函数：`transport::git_command_timeout(args)` —— 上述四个操作返回 `None`，
  读类命令保留 `LOCAL_GIT_TIMEOUT`（一个卡住的轮询不应占死调用方）。
  前端对称：**所有**入口（Git 面板 `useGitActions` / `ProjectsPanel` / `CommitDialog`）
  对这四个操作一律**不包 `withTimeout`**（stage/discard 保留 30s），且统一经
  `runGitConsoleOp` 编排 —— 新增入口必须复用同一编排，否则会重新引入
  「正常慢被 30s 误判成失败、后端进程继续跑」。**护栏**：
  `check_long_git_op_wall_clock`（禁 `withTimeout(push|pull|fetch|commitFiles(…)`）。
- 无界期间的挂死防护不是调大上限，而是**取消通道**；SSH 交互式凭据/指纹提示仍会挂起
  （`BatchMode` 未设，与 VS Code 的 askpass 是已知差距）。
- `pull` 内嵌的 `merge --ff-only` 保留上界：纯本地毫秒级操作，不满足「没有上界」的判据。

### 13.1 工作树内容操作同属无上界（2026-11-20）

判据的第二类来源是**文件系统规模**，不只是 hook 与网络：`git worktree add`（整棵 checkout）
与 `git worktree remove`（递归删除整棵工作树）的耗时由工作树体积决定，本仓实测同目录兄弟项
`~/.neeko/worktrees/feat-team` = **58 GB / 143,975 个文件**。

- `git_command_timeout` 的分类：`["worktree", "add" | "remove"]` ⇒ `None`；
  其余 worktree 子命令（`list` / `prune` / `lock` / `unlock` / `repair`）**保留**上界 ——
  它们只碰元数据，且 `ProjectScope::resolve` 依赖 `worktree list`（卡住的轮询不应占死调用方）。
- **事故形态（2026-11-20）**：30s 上限到点 ⇒ 前端弹「Failed to remove worktree」，
  而删除进程继续跑完（超时只停止等待、不杀进程）⇒ 目录与 `.git/worktrees/<name>` 都没了、
  `git worktree list` 也不再列它。用户重试只能得到 `fatal: '<path>' is not a working tree`。
- **幂等契约**：`operations::remove_worktree` 把该文案（`is not a working tree`）视为
  **目标状态已达成**的成功路径，仍执行 `invalidate_caches` 与调用方的 `release_workspace` /
  主仓刷新 —— 否则超时后那次「其实成功」的删除会永久泄漏该单元的 status 槽与 watcher。
  真错误（`is a main working tree` / `validation failed…` / 非仓库）继续上抛。
- **文本匹配是 §11 的例外，理由可证**：上述三种失败**同为 exit 128**（都走 `die()` 路径），
  确定性字段区分不了；不像 `has_head` 有 exit-1 这个确定信号。因此三条文案由
  `operations/worktree/remove_tests.rs` 逐条钉住，换 git 版本时该文件先红。
- **已知缺口**：`worktree remove` 没有 per-op 取消通道（`operations::remove_worktree` 走
  `GitRunHooks::none()`，也不占 `GitSyncSlots`）。无界 + 不可取消意味着挂死的工作树操作
  只能等操作系统返回或退出应用（退出路径的 `kill_all_live` 仍覆盖它）。要补就按上方取消通道
  接 `begin_git_run`，但侧栏删除不是 Console 运行、没有对应的 Cancel 出口，故本次**不**接 ——
  记在这里作为例外，不要当成「已经可取消」。

**取消通道（Workspace单飞 + 目标限定）**：`AppStateWrapper.git_sync` 是 `GitSyncSlots`
注册表（`Mutex<HashMap<WorkspaceRef::key(), GitSyncEntry>>`，`GitSyncHandle` 是 watch 通道，
与 `CloneHandle` 同构）。**互斥粒度 = Workspace**（`WorkspaceRef::key()`）：同一单元
（同 HEAD/index/workdir）串行、主仓与各 linked worktree 并行 —— 与 §12 的身份模型一致
（`git status` 的写入单位是Workspace，不是 project，也不是全局进程）；跨仓不再误拒。
`cancel_git_sync(console_run_id)` 经 `GitSyncEntry::matches` 只取消 run id 匹配的运行
（前端 tab 是仓库级的，匹配把两个身份面钉在一起，避免陈旧 run id 误取消别的仓库）；
`None` = 取消全部。命令层唯一装配点 `begin_git_run(state, repo, app_handle, run_id)`
（占槽 + 产 hooks，任何返回路径由 RAII `GitSyncGuard` 释放）。transport 侧用 `select!` 让
「读流 + 等退出」与取消信号赛跑，取消时调用 kill 闭包 —— spawn 带 `kill_tree`，
pre-push 的 pnpm → vitest/cargo 整棵树一起摘除（实测：取消后无残留 `sleep` 进程）。
取消时等待 kill 确认有界（`executor::collect` 的 `KILL_GRACE = 5s`）：远端 kill 确认
（SSH 新通道）可能永不到达，无界等待会让该单元永久 busy、前端 tab 永远 `stopping`；超时仍
按 `Killed` 返回（信号已尽力发出，宁可放行槽也不永久卡死）。
同单元第二个写操作争 index 锁从「偶发失败」变为显式拒绝
（`AppError::Conflict`，文案 `common/git/transport/cancel.rs::BUSY_MESSAGE`，与前端
`GIT_BUSY_MESSAGE` 同文案且两端各有 pin 测试）。Console 侧：Cancel 按钮 →
`taskStore.cancelGitConsole(runId)`（状态置 `stopping` + 把 runId 透给后端）→ 后端被杀 →
命令 reject → `finalizeRun` 按 `[Stopped]` 收尾（不计失败、不弹错误 toast）。

**可见性**：四个操作把 stdout/stderr 按 UTF-8 边界成块（跨读边界的多字节字符在
`executor::collect_child_output_streaming` 补齐，不产生 `U+FFFD`）经
`git-operation-output` 事件推给 Console。**事件必须合流**：`drain_stream` 按
`FLUSH_BYTES`(16KB) / `FLUSH_INTERVAL`(50ms) 把高频小读攒成低频事件、EOF 强制冲刷尾巴 ——
macOS 上 Tauri 事件送达 = 每次 `evaluateJavaScript`，逐读块 `emit` 会把长操作输出风暴
放大成同类内存压力（对照终端合流泵）。红线 5：常量单源在 `git/events.rs`，前端常量在
`shared/events.ts`、payload 在 `shared/types/git.ts`；事件按 `consoleRunId` 落入
`taskStore.openGitConsole` 的仓库级 tab（一仓一 tab），app 级订阅 `useGitConsoleBridge`
保证面板关闭期间继续收流。hook 输出走 stderr —— 这是「推送成功却看不到任何输出」的根因
（成功路径旧实现丢弃 stderr）。前端编排单点在 `features/git/api/gitConsoleRun.ts`：
`runGitConsoleOp` 统一 begin → 成功/认证/失败收尾，并在**该仓 tab 已有 run 在飞
（`running` 或 `stopping`）时返回 `busy` 且不触碰 tab** —— 多个入口共用同一个仓库级 tab，
若不去重，第二个入口的失败收尾会把正在跑的第一个 run 误标 `failed`（旧 run 的 reject 回调
也会误伤被接管的新 tab）。

**认证分支与文案的单一来源（2026-11-03）**：`PushOutcome` 的 `AuthRequired` 判定与 SSH 文案收在
`gitConsoleRun.ts` 的 `isAuthRequired`（type guard，可直接作 `isAuthRequired` 选项传入）/ 
`SSH_AUTH_FAILED_MESSAGE` / `authRequiredMessage(outcome, fixHint)` —— 共享的是**事实**
（SSH 分支 / 远端 URL / 用户名提示），随上下文变的是「去哪儿修」（提交对话框就在 Git 面板里、
侧栏 toast 不在），由调用方传一句 `fixHint`。此前 `(o) => 'AuthRequired' in o` 散在 6 处、
SSH 文案 2 份、`pushOutcomeMsg` 3 份：写错一次就是把认证失败当成功（Console 记 ok 还弹
「Pushed successfully」）。侧栏的 push/pull 另抽了 `features/project/hooks/useGitConsoleActions`：
两个入口原本是逐行相同的 handler，现在只差 `REMOTE_GIT_OPS` 表里的一行（加 `fetch` 即加一行），
路径解析 / Console / busy / 取消 / 认证 / 刷新只留一份。

**DRY（同一生命周期只留一份）**：命令层的「占槽 + 产 hooks」收敛到 `begin_git_run`
（此前 7 处各写一段）；Local / WSL / SSH 的「spawn 包装器 → 流式采集 → 取消赛跑 →
错误映射」收敛到 `transport::run_spawn_streaming` + `finish_git_output`（此前三份复制）。
`GitTransport::run_git_opts_streaming` 的默认实现**只服务测试假实现**（静默退化为聚合调用、
忽略 hooks）；它是唯一生产实现 `ExecTarget` 必须覆写的方法 —— 与红线 3「默认体不得回落
同步核心」同理，默认体不得成为生产路径。

**退出收敛（子进程登记表）**：git 传输层用 `kill_tree` 自组 spawn，但 kill 动作只在**主动取消**时被
调用 —— 应用退出 / 运行时空停时 future 被丢弃、kill 不执行，整棵树（git → hook → pnpm →
vitest/cargo）会孤儿化。`common/executor` 的 `child_registry` 让子进程**存活期**登记它的 `KillFn`
（= `Arc<dyn Fn() -> KillFuture>`，**与取消共用同一个动作**；动作的宿主/远端差异由 executor 在构造时
按 `ExecTarget` 定下，执行器与登记表都不分支执行目标）。

**2026-10-25 修正：登记已下沉到 `ExecChild::new_with_pid`，按 `kill_tree` 自动完成。**
早先登记是调用点的可选动作，全仓 16 个 spawn 点只有 git 这一处做了 —— `opencode serve` / LSP /
DAP / pi rpc 因此在应用退出时全部孤儿化。git 落地时那行 `register(child.kill_action())`
**已删除**：留着会让同一进程进表两次。登记的生命周期 ≡ kill 句柄（lease 捕获在 kill 闭包内），
所以 `collect_child_output_streaming_cancellable` 拆出的 `KillFn` 存活期间它一直在表里。
细节见 `backend/concurrency-guidelines.md` §5b。

`AppStateWrapper::shutdown_background_and_exit` 的 CleanupTask（`"git-children"`，现覆盖全部
kill_tree 子进程）在所有后台服务关停前调 `kill_all_live()`，逐个同步驱动该动作（确认有界 5s）：

- **宿主本地（Local / WSL）** 的动作 = 本地进程组树杀（`platform::process_spawn::kill_process_tree`，
  红线 10 门面）；
- **远端（SSH）** 的动作 = 在**远端**新开一个通道执行 `kill -9 -<remote_pid>`。**绝不能本地按 pid 杀**
  —— 远端 pid 与本地 pid 取值区间无关联，按 pid 本地树杀会误杀本机无关进程。

已结束的项早已注销 ⇒ 降低 pid / 进程组复用误杀。「运行期 future 被 drop（非退出）自动树杀」不在范围
（无取消协议时该场景不可达）。

**测试**：`transport/tests.rs`（`git_command_timeout_leaves_long_ops_unbounded` +
流式交付与聚合逐字一致）、`transport/cancel.rs`（取消先于等待 / 唤醒等待者 /
`GitSyncEntry::matches` 只命中同关联标识 / `GitSyncSlots` 同单元互斥·异单元并行·守卫释放 /
busy → `AppError::Conflict`）、`executor/collect.rs`（取消杀进程闭包 + 返回 Killed /
kill 不收敛仍有界返回 / 合流：小读合流 / 宽限交付 / EOF 尾巴不丢）、`git/events.rs`（run id 校验 /
流标签 / 原样回传）、`operations/tests.rs`（`commit_files` 输出实时进 sink；
`push_cancel_aborts_pre_push_hook_and_returns_promptly` 端到端取消 + 树杀）、
前端 `gitConsoleRun.test.ts`（busy / stopping 不接管 / 取消返回 stopped /
认证收尾 / ok 透传 runId）、`taskStore.gitConsole.test.ts`（稳定去重 / 追加 / 失败态 /
取消置 stopping 且透传 runId）、`useGitActions.test.ts`（runId 透传、AuthRequired 收尾、
悬挂 200s 不判失败、取消后 [Stopped] 收尾且不弹错误 toast）。

## 14. 派生值新鲜度契约（依赖集合 ⊆ 监听集合）与 ahead/behind 单源

**第一性原理**：仓库是文件系统数据库，UI 里的一切都是「磁盘状态 → 派生值」的缓存。缓存新鲜度
是一条**集合包含**关系：

> `被监听/被触发重算的输入集合 ⊇ 该派生值依赖的输入集合`

落在监听集合之外的输入 = **无上界陈旧**（不是「慢」，是「永不自己更新」）。历史缺陷：Changes
面板的 ahead/behind 徽标依赖 `refs`（本地分支 ref + remote-tracking ref），而 git-meta watcher
只覆盖 `HEAD` / `index`、heartbeat 只重算 porcelain+branch —— 外部 `git push` 改写的
`.git/refs/remotes/**` 无人监听，徽标无界陈旧（2026-10-07 修复）。

**契约**：

1. **一个Workspace的展示态 = 一个派生值、一个生产者**（与 §12 同一前提）：
   `GitStatusSnapshot = f(HEAD, index, workdir, refs)`，其中 `entries/truncated/branch` 来自前三者，
   **`ahead` / `behind` 来自 refs**。四个输入都必须落在同一套监听里，产物必须随**同一个
   `version`** 经**同一条 `git-status-snapshot` 通道**投递。
2. **refs 监听范围**：git-meta watcher 除 `HEAD` / `index` 外，还要监听 **`refs/`（递归）** 与
   **`packed-refs`**（linked worktree 的 refs / packed-refs 位于 shared common gitdir，由
   `resolve_common_git_dir` 定位；`packed_refs` 的父目录需单独非递归监听）。外部 `git push`
   改写 loose ref（实测 `refs/remotes/origin/<branch>`）即被捕获。
3. **监听层只发信号，不携带事实**：refs 回调只 `ThrottleScheduler.send(())`，由 worker 的
   查询-比较闸门决定是否 emit；**不新增事件名**（红线 5）、不 emit、不形成「写 refs → 事件 →
   再写」自反馈。
4. **change gate 比较「即将 emit 的快照本身」，而非一组平行局部变量**：`GitStatusSnapshot`
   `derive(PartialEq)`，worker 先组装候选快照（`version` 归零 —— 登记表 `StatusStore::upsert` 盖章，
   worker 私有 counter 已被覆盖），再以 `last_snapshot.as_ref() == Some(&candidate)` 判定。
   新增快照字段**自动纳入闸门**，不需要维护一组布尔合取 —— 历史写法
   `current == last_status && current_branch == last_branch && ahead == last_ahead && behind == last_behind`
   已退役：它要求每加一个派生字段都手动补进合取，漏一个就是「静默永不 emit」（本 bug 的形态）。
   折叠摘要（gate-only 探针，不进快照载荷）仍单独比较；未知一律放行（宁可多发，不可漏发）。
5. **计算语义**：`git rev-list --left-right --count @{upstream}...HEAD`，left=behind、right=ahead；
   无 upstream / detached / 命令失败 → `(0, 0)`（不是错误）。**解析的唯一实现**是
   `common/git/parsers/ahead_behind.rs::parse_ahead_behind` —— worker（同步 facade）与
   `operations::get_ahead_behind`（async transport）都委托它，禁止各自 `split('\t')`（两处实现 = 两处可漂移口径）。
   **禁止硬编码 `origin/`** —— 非 origin 远端会算错（唯一入口 `operations::get_ahead_behind`，
   仓库存在性校验交 `transport.is_git_repo`，**不得**用宿主 `assert_git_repo_async`
   （WSL/SSH 会误判非仓库并静默归零））。
   即使仓库存在 `origin/<branch>`，只要当前分支没配置 upstream（`@{upstream}` 解析失败），此处也
   一律报 `(0, 0)` / 命令错误，而**不再**退回按 `origin/<branch>` 计数 —— 这是更正确的语义。
6. **条目上限与快照承载是同一条不变量**：`MAX_STATUS_ENTRIES` 与 `truncated` 由
   `GitStatusSnapshot::enforce_entry_cap()` **单点施加**（worker 与 pull 生产者共用），
   禁止各自 `truncate`（重复实现即两处上限可漂移，且 pull 侧容易漏掉 `truncated`）。
   pull 生产者构造**完整快照**后交 `record_pull(snapshot, computed_from)`（不再用
   `(repo, entries, branch, ahead, behind)` 的伸缩参数 —— 下一个派生面不必再改签名）。
7. **前端单通道消费**：`useGitStatusEventsSync` 在**快照被 version gate 接受后**才
   `setAheadBehind(workspace_key, {ahead, behind})`（被拒的陈旧快照不得覆盖徽标）；不得再有第二条
   pull 写入点。`useAheadBehindSync` 只作冷启动初始种子（快照到达前），语义与键（`WorkspaceKey`）与
   快照同形。

**Wrong**：

```rust
// 监听只有 HEAD/index；ahead/behind 靠独立 pull + 散落触发 —— 外部 push 永不触发
```

**Correct**：

```rust
// 组装候选快照 → 整值比较（新增字段自动入闸，无需维护布尔合取）
let mut candidate = GitStatusSnapshot::for_unit(&repo, 0);
// candidate.branch / entries / ahead / behind = ...
candidate.enforce_entry_cap();
let changed = last_snapshot.as_ref() != Some(&candidate) || collapsed_digest.is_unknown();
if changed {
    last_snapshot = Some(candidate.clone());
    on_change(candidate); // 注册表盖章 version
}
```

**测试**：`status_worker/worker.rs`（`ahead_behind_*` 三态 + **`worker_emits_new_snapshot_on_pure_ref_change`**
回归钉子 —— 撤掉 ahead/behind 参与比较即超时）、`parsers/ahead_behind.rs`（left/right→behind/ahead、
缺字段 / 非法 / 空白容错）、`git_meta/classify.rs`（`refs/heads|remotes/**`、`packed-refs` → `RefsChanged`；
`config`/`ORIG_HEAD` → `Nothing`）、`git_meta/tests/watcher.rs`（真实 FS 写 refs / common-gitdir
packed-refs 触发 `on_refs_changed`；common-dir watch 失败仍存活）、
`manager/lifecycle_tests.rs`（`external_ref_update_pushes_a_new_snapshot_without_manual_poke`：
watcher→scheduler→worker→snapshot 端到端，无手动 poke）、`git/services/status.rs`（远端 pull
生产者填 `ahead/behind`；`get_ahead_behind` 走 transport 校验而非宿主 fs）、前端
`useGitStatusEventsSync.test.ts`（快照写入徽标；**被拒快照不得覆盖**）。

**已知例外（R6 / D5，勿当 bug 反复调查）**：被 `.gitignore` 忽略的文件即使已在编辑器中打开，
也**不随外部变化 live-refresh** —— 内容事件按 gitignore 过滤（`relevant_event_paths`），监听边界按
R1 上界剪枝，ignored 子树内部不产生任何监听输入。这是**显式契约**而非缺陷；若需要「已打开文件
按路径订阅」另开任务。

**监听边界的物理实现（W2）**：macOS 通过 `FSEventStreamSetExclusionPaths` 物理排除
`WatchManifest.ignored_roots`，但排除集合是 ignore 规则的**派生值** —— 规则变化时必须重组流
（`registration/maintenance.rs` 的 `ReloadAll` → `PlatformWatcher::set_exclusion_paths`），否则
**撤销忽略**后新可见子树永不投递事件（违反本节的**下端界**）。新增能物理排除的后端必须复用同
一重建落点。规则变化还必须向 tree-debounce 投递 `TreeChangeMsg::FullRefresh`（`manager/callbacks.rs`
的 rules_changed 分支）：ignored 灰显只活在读层快照（`FileNode.ignored`，读树时计算一次），且纯
内容编辑不是结构事件、不会自发触发树刷新 —— 不主动请求全量刷新（emit 空 dirs = 前端全树兜底），
前端已展示节点的灰显会停在旧值（2026-11 修复；测试
`gitignore_content_change_requests_full_tree_refresh` + `debounce::tests` 三条）。同一分支还必须
失效**读层现场构建的过滤器缓存**（`LOCAL_GITIGNORE_CACHE`，服务单元未挂载窗口的读）——其原驱动者
（worktree 区域回调）在 per-unit 重构中随流删除，缓存曾长期无人失效（2026-11 复盘接回，测试
`gitignore_change_invalidates_read_layer_filter_cache`；已知边界：单元未挂载期间的规则变化无事件源
观测，挂载后共享过滤器接管）。

**`Flag::Rescan` 必须触发全量树刷新（`manager/callbacks.rs`）**：macOS `MustScanSubDirs` 与 Linux
`Q_OVERFLOW` 以 `Ok(EventKind::Other + Flag::Rescan)` 投递（`event.need_rescan()`），不是 `Err`。
`EventKind::Other` 非结构事件，漏掉它意味着批量 checkout / 事件溢出后的增删永久不进文件树。
契约：与规则变化合并意图后投递一次 `TreeChangeMsg::FullRefresh`（空 `dirs` = 前端全量重载已缓存
目录，两条件同命中不重复投递）；`ReloadAll` 对规则变化必投、对 Rescan 仅在
`watch_backend().registers_selectively()`（逐目录注册）下补投（补挂漏事件窗口新建的目录；
macOS 整树递归 / 排除流不重建排除流）。测试：
`rescan_flag_requests_full_tree_refresh_and_registration_reload`、
`rescan_flag_on_subdirectory_requests_full_tree_refresh`、
`gitignore_rescan_combined_requests_full_refresh_and_reload_once`。

**已知例外之二（W2 物理排除 + `!` 重包含，勿当 bug 反复调查）**：macOS 的 exclusion 按**顶层
ignored 根**整体置入（`FSEventStreamSetExclusionPaths` 无否定语义），因此对被排除子树**内部**
的 `!reinclude` 路径不投递事件（过滤 / 读层仍正确，重挂载后恢复）。这是物理排除的固有能力边界，
详见 `tasks/10-09-watcher-boundary-cost-model/design.md` §3.5；与上面的 R6 例外同属「监听集合
只保证下界」的显式登记，不是缺陷。

**排除集合的两条硬约束（2026-10，实测取证）**：

1. **8 条是硬上限，超限则全失效**。`FSEventStreamSetExclusionPaths` 传 9 条返回 `false`，
   且**一条都不生效**（传 12 条实测：内核排除完全失效，只剩回调过滤）。Apple 头文件原文
   “A maximum of 8 directories maybe specified”。Neeko 的 `take(MAX_FSEVENT_EXCLUSIONS)`
   避开了这个陷阱 —— **优于 `@parcel/watcher`**（它把所有忽略路径都塞进去并忽略返回值，
   VS Code 继承该行为）。故**不要**为了「更彻底」而取消截断。
2. **截断前必须按成本排序，不能保序**。`WatchManifest.ignored_roots` 的顺序来自 `read_dir`
   （无保证），保序会让 `target` / `node_modules` 落到第 9 位而失去内核排除。
   `platform/watch_backend/factory.rs::build_exclusion_paths` 是**唯一**的集合归一入口
   （挂载期与 `ReloadAll` 两个调用点都经它），排序在它内部完成：
   键为 `(tier, depth, file_name)`，全部 `Ord` ⇒ 结果与遍历序无关。

   档位是**三档**（不是两档）：tier 0 = `target`/`node_modules`/`DerivedData`/`Pods`；
   两档制实测会被小目录挤掉大目录（一个 33 个 ignored 根的仓库里，8 个名额被 4 个
   `__pycache__` 占抵，而后者仅 138 个文件、`node_modules` 有 41843 个）。

   ⚠️ **档位表是启发式，不是忽略判定**：哪些路径被排除完全由 `GitIgnoreFilter` 决定，
   排序只决定「超过 8 个时保留哪 8 个」。新增目录名只能改这两张表，**不得**在排序函数里
   加新的忽略规则。

   两条路径都必须保留**截断 warn**（`with_exclusions` 与 `update_exclusions`）——
   `update_exclusions` 曾经静默截断，使「编辑 `.gitignore` 新增的根为何没被排除」无从排查。
   另有一条 `info!` 记录 `exclusion_roots=<applied>/<requested> truncated=<bool>`
   并列出具体生效的根（同名目录在不同子树下靠父目录区分）。

## 15. git 命令寻址契约（`WorkspaceSession` 唯一地址）

**第一性原理**：一次 git 操作的真值依赖是 `(Workspace, 操作)`。地址必须能表达「哪个
Workspace」，且不能比这更少。前端可手搓的散参（`worktreePath?: string | null` 可选且默认错）
与后端两个可独立缺失的 wire 字段，都是「地址可拆分」的形态 —— 故统一为一个不可拆的地址对象。

**契约**：

1. **唯一地址类型** = `WorkspaceSession`（`common/git/workspace_ref.rs`；`#[serde(rename_all = "camelCase")]`
   → wire `{ projectId, worktreePath }`，与前端的 `WorkspaceSession` 逐字节同形）。**不新增第二地址类型**。
2. **唯一解析入口** = `AppStateWrapper::resolve_workspace_target(&WorkspaceSession)`（→ `(ExecTarget, WorkspaceRef)`）。
   `git/commands/**` 与 `agent/commands_commit.rs` **不得**直调更底层的
   `resolve_workspace(&str, Option<&str>)`（那是 DAP / watcher 等域仍在用的内部实现，
   两个外观并存时改校验/归一必然漏一处）。
3. **前端唯一派生点**：调用点地址来自 `activeWorkspaceSession(projectId)` /
   `WorkspaceSession.of` / `fromKey` / `fromKeyOrId`；禁止手搓 `{ projectId, worktreePath }` 字面量
   （class 私有构造已挡直接 `new`，护栏 `check_workspace_session_addressing` 兜底 `as` / 类型标注两形）。
4. **前端命令面**：`gitApi.ts` 全部函数首参 = `workspace: WorkspaceSession`（invoke 载荷 `{ workspace, … }`，
   与 file 域同形）；`ProjectCommands`（`commandFactory.ts`）**纯委托** `gitApi`（不再自建 invoke）。

### 15.1 例外：参数语义不是「在哪个 workspace 执行」的命令

逐个判定，**不机械全改**（给不需要地址的命令塞地址对象是 YAGNI 违反）：

| 命令 | `worktreePath` 的语义 | 处置 |
| --- | --- | --- |
| `create_worktree` / `remove_worktree` / `rename_worktree` / `is_worktree_dirty` | **被操作的目标**（worktree 名/路径） | 签名不收 `workspace`（目标 ≠ 地址） |
| `cancelGitSync(runId)` | 按 run id 取消 | 不收 |
| `isGhInstalled` / `isGhAuthenticated` / `getRemoteHomeDir` | 宿主/环境探测 | 不收 |
| `canonical_worktree_path` / `is_git_repo` | 只需 project 环境（前者只归一一个给定路径） | 不收 |

**已收对象（含原先被误列为 C 类的）**：`branch.rs`（`checkout_branch` / `create_branch` /
`delete_branch` / `rename_branch` / `create_and_switch_branch` / `checkout_detached`）与 `pr.rs`
（`list_prs` / … / `add_comment_reaction` 共 16 个）均改收 `workspace: WorkspaceSession`；
`set_visible_workspaces`（C4 前的 `set_active_workspace` 亦然）—— 它声明/激活的就是具体 Workspace 集合。

**`search` 域（本次落地）**：`search/commands.rs::search_run` 同样收首参 `workspace: WorkspaceSession`
（原先只收 `project_id` 并自行 `project_manager.get_project(...).path` 取根）。它不属 git 域，但同一
条不变量适用：**「在哪个 Workspace 执行」的命令不得自行读项目表取根**。
三重基准错位的完整形态（扫错根 / 结果路径基准与点击打开基准不一致 / 同一列表两种基准）
与前端同源契约见 [`docs/domain-model.md`](../../../docs/domain-model.md)「寻址根 vs 展示根」的 search 段。
`SearchPage.project_id` 保留但**降为元数据**（前端不参与寻址）。

> 例外只针对**命令签名**（参数形态）。**内部**解析仍然收口：worktree 操作命令为「被操作的
> 单元」解析身份以便 `release_workspace` 时，也经 `resolve_workspace_target`（用
> `WorkspaceSession::of(project_id, Some(identity))` 构造地址）—— 使「git 域解析入口唯一」成为
> 无例外的不变量（AC3 的 `rg` 字面零命中）。

### 15.2 护栏与判据

- 护栏 `tools/guards/checks/check_workspace_session_addressing.py`（接入 `local` / `ci`）：
  A1 判据（无条件：git 域不得直调 `resolve_workspace(`，AC3 字面零命中）、
  A2 判据（收 `workspace: WorkspaceSession` 的命令不得调 `resolve_project(`，防丢 worktree 维度）、
  B 判据（`gitApi.ts` 不得留 `worktreePath` 散参形参，C 类例外豁免）、
  C 判据（不得 `as WorkspaceSession` / 类型标注伪造地址）。
- 零命中的验收命令：`rg "resolve_workspace\(" src-tauri/src/git/commands/ src-tauri/src/agent/commands_commit.rs`。
- **行为零变更**：本契约只改「地址怎么传」与「谁解析」，不改超时 / 错误分类 / 只读语义注入 / 事件载荷。

### 15.3 运行根（cwd）按 Workspace 寻址（terminal / task 域）

#### 1. Scope / Trigger

- Trigger：交互终端与任务运行（Task Console）的**进程运行根 `cwd`** 是 Workspace 的纯函数
  （`cwd(session) = session.worktreePath ?? project.path ≡ WorkspaceRef::root()`），而历史实现把它当
  Project 级属性：前端 `taskStore.runTask` 缺省 `activeProject.path`；后端 `create_terminal_session`
  身份是 `project_id` + 不透明 `working_dir`，缺省 `unwrap_or(project_path)` fail-open；WSL/Remote
  分支直接丢弃 `working_dir`。结果：worktree 下任务在主仓执行、WSL/Remote worktree 无解。
- Scope：`terminal/commands.rs::create_terminal_session`、`terminal/router.rs`、`terminal/manager.rs`、
  `terminal/remote.rs`、`terminal/services.rs::resolve_terminal_cwd`；前端 `terminalApi` / `taskApi` /
  `strategies/index.ts` / `taskStore.runTask` / `taskRunner` / `TaskRunButton` / `runner/exec/context.ts`。

#### 2. Signatures

```rust
// 命令：首参 = Workspace 地址（不再是 project_id + 裸路径）
create_terminal_session(workspace: WorkspaceSession, cols, rows,
                        shell: Option<String>, working_dir: Option<String>,
                        command: Option<String>, state, app_handle) -> Result<TerminalSession, AppError>

// 解析：单一核心 + 按需投影（避免同一事实两次读项目）
//   resolve_workspace_core(project_id, worktree_path) -> (ProjectEnvironment, ExecTarget, WorkspaceRef)
//   resolve_workspace               -> (ExecTarget, WorkspaceRef)      // git/file 域
//   resolve_workspace_target_with_env -> ResolvedWorkspace             // 终端等需要项目环境

// 纯函数（可单测，env-blind）：缺省 = workspace_root；覆盖须在该 Workspace 内
async fn resolve_terminal_cwd(target: &ExecTarget, workspace_root: &str,
                              work_dir: Option<&str>) -> Result<String, AppError>

// 传输分发：workspace_root（项目级产物/主题）与 cwd（进程运行目录）分离
router.create_session(env, workspace_root, cwd, cols, rows, shell, command, app_handle)
remote.create_session(host, port, username, auth, workspace_root, cwd, cols, rows, app_handle)
```

```ts
// 前端命令面（invoke 载荷 `{ workspace, … }`，workspace = { projectId, worktreePath }）
createTerminalSession(workspace: WorkspaceSession, cols, rows, shell, workingDir, command)
startTaskProcessSession(workspace: WorkspaceSession, cols, rows, workingDir, command)
// 运行根派生唯一 mint（workspaceStore 内提供两种形态，均委托 workspaceRootOf）
activeWorkspaceRootOf(projectId, projectPath)        // 命令式
useActiveWorkspaceRoot(projectId, projectPath)       // 渲染期
// runCwdOf(ctx) === activeWorkspaceRootOf(ctx.projectId, ctx.projectPath ?? '')
```

#### 3. Contracts

- **身份**：命令边界只收 `WorkspaceSession`；后端唯一经 `resolve_workspace_target(&workspace)` 解析，
  **禁止** `resolve_project(`（丢 worktree 维度）。
- **缺省 cwd**：`repo.root()`（工作树根 / 项目根）。删除 `working_dir.unwrap_or(project_path)` fail-open。
- **`working_dir` 覆盖**：可选，语义 = 该 Workspace 内的绝对路径；经 `CheckoutPath::resolve_async` 归一
  并校验 within `repo.root()`，越界 → `AppError::InvalidInput`（显式失败，不静默回落）。
- **会话拆除同样只走 router**：`stop_task` 等侧拆除必经 `TerminalRouter::close_session`
  （它 `take_owner` 既路由到 PTY/SSH 又释放归属登记）；**禁止** `terminal_router.local()` /
  `.remote()` 直连关闭（会静默漏掉 SSH 会话并泄漏 `owners` 项）。回归测试：
  `router::tests::close_session_releases_the_owner_registration`（`take_owner` 退回 `owner_of` 即红）；
  护栏 **G4**（`check_terminal_run_root`）把旁路形态钉成机器判据（豁免：router 自身 /
  `app_state.rs` 取实例 / `connection/commands.rs` 连接级能力）。
- **已知缺口（另列任务）**：`remove_project` 已收敛到 `close_session(&project_id)`（不再绕过路由），
  但会话主键是 UUID session id ⇒ 它实际关不到任何会话（行为与修正前一致：原 `.local()` 亦永不命中）。
  真正修需要 project→sessions 索引。
- **三环境同构**：Local / WSL / Remote 承接同一个已解析 `cwd`（环境是传输维度，红线 10）；
  `workspace_root` 单独传给主题准备（`prepare_project_theme` / `setup_remote_opencode_theme`），
  避免语言 runner 的模块子目录覆盖把主题产物写进子目录。
- **前端零运行根**：交互终端不传 cwd（后端从 session 派生）；任务侧 cwd 经 `workspaceRootOf` 派生。
- **任务配置存储口径不变**：saved task 仍在 `<project>/.neeko/tasks.json`（跨 worktree 共享），
  仅「发现 / 展示 / 执行」路径 Workspace 化。

#### 4. Validation & Error Matrix

| 条件 | 结果 |
| --- | --- |
| `working_dir = None` | cwd = `repo.root()` |
| `working_dir` 在根之内 | cwd = 归一后的子目录 |
| `working_dir` 越界（`..` 逃出根） | `Err(AppError::InvalidInput)`（不静默） |
| worktree 激活 | cwd = 工作树根（Local/WSL/Remote 同） |
| 无 active project | 前端不发起（`runTask` 返回 null） |

#### 5. Good / Base / Bad Cases

- Good：worktree 下点 Run Task，`pwd` = 工作树根，产物落工作树，主仓 git 工作区不受影响。
- Base：主仓任务行为不变（cwd = 项目根）。
- Bad：`taskStore.runTask` 缺省用 `activeProject.path`（worktree 下命令打在主仓）；后端
  `unwrap_or(project_path)`（缺省 fail-open）。

#### 6. Tests Required

- Rust：`terminal/services.rs` 的 `resolve_terminal_cwd`（None→root / 子目录→within / 越界→Err / 边界）。
- 前端：`shared/store/__tests__/taskStore.runRoot.test.ts`（worktree cwd = 工作树路径，主仓 = 项目根，
  `options.cwd` 覆盖优先）。
- 护栏：`tools/guards/checks/check_terminal_run_root.py`（G1 身份 / G2 禁 fail-open /
  G3 前端禁裸 project 运行根）+ `tools/guards/tests/test_check_terminal_run_root.py`。
- 验收零命中：`rg "resolve_project\(" src-tauri/src/terminal/`、
  `rg "unwrap_or\(project_path\)" src-tauri/src/terminal/`、
  `rg "session\.worktreePath \?\? activeProject\.path" src/features/terminal`。

#### 7. Wrong vs Correct

##### Wrong

```rust
// 身份 project 级 + 缺省静默回落主仓 + WSL/Remote 丢弃 working_dir
create_terminal_session(project_id, …, working_dir)
let cwd = working_dir.as_deref().unwrap_or(project_path);   // fail-open
```

```ts
// 前端自算运行根 / 用项目级 path 当缺省
const projectPath = options?.cwd || activeProject.path || '';  // runTask cwd 缺省
```

##### Correct

```rust
// 身份 WorkspaceSession → 唯一解析 → repo.root() 缺省；覆盖 within-root
let (target, repo) = state.resolve_workspace_target(&workspace).await?;
let cwd = resolve_terminal_cwd(&target, repo.root(), working_dir.as_deref()).await?;
```

```ts
// 运行根由 Workspace 身份派生（唯一 mint）
const workspace = activeWorkspaceSession(activeProject.id);
startTaskProcess({ workspace, cwd: options?.cwd, … });   // taskStore 内部缺省 = workspaceRootOf
```

## 16. 读路径的快照边界（一次调用 = 一份快照）2026-12-08

### 1. Scope / Trigger

- Trigger：一次「打开远程项目」跑 11 条 git 命令。其中 status 链路是**三条顺序命令**
  （`status --porcelain` / `rev-parse --abbrev-ref HEAD` / `rev-list --left-right --count`），
  跨越三个时刻 —— 中间任何 commit / checkout / fetch 都会让快照**自相矛盾**
  （branch 是新的、entries 是旧的、ahead 更旧）。这不是性能问题，是正确性问题：
  快照的语义是「这一瞬间该单元的状态」。
- 同时发现实现侧重复：`rev-parse --abbrev-ref HEAD` 在 6 处各写一遍且**归一规则各不相同**
  （detached 分别渲染成 `"HEAD (detached)"` / `"HEAD"` / 原样透传）；分支清单去重规则
  （shell / git2）逐字重复两份；worktree 清单**三份**实现，其中 Local 侧对每个 worktree
  再跑 2 条 `rev-parse`（N+1，而 `worktree list --porcelain` 已含 `HEAD` 与 `branch`）。
- Scope：`common/git/parsers/{work_status_v2,layout,branch_name,entry}.rs`（新增）、
  `status_worker/worker.rs`、`operations/{files,info,log,worktree,sync}.rs`、
  `local/{branch,worktree}.rs`、`transport/mod.rs`。

### 2. 两条快照边界

两类数据的**一致性要求不同**，因此边界不同：

| 边界 | 内容 | 取数方式 | 一致性 |
| --- | --- | --- | --- |
| **`WorkStatus`** | entries / branch / ahead / behind | 单条 `git status --porcelain=v2 -z --branch` | 高频，**必须**同一次读取 |
| **`RepoLayout`** | current_branch / branches / worktrees / provider | Local 走 git2；WSL/SSH 走一条脚本 | 低频结构，可合并成一次往返 |

合并两者会让 layout 跟着高频 status 重算，且脚本变长、失败归因变模糊。

### 3. Contracts

1. **`parse_work_status_v2` 是读路径的唯一条目解析入口。** v1 的 `parse_status_line` 保留，
   但只服务**对拍测试**与 worker 的「真值对照」—— 生产读路径不得再用 v1。
2. **v2 的 `.` 必须归一成空格。** v2 用 `.` 表示「该侧未修改」，v1 用空格；
   `FileChange.index_status` / `worktree_status` 直接透传 XY 字符，前端
   `gitStatusGroups` / `conflictEntry` 按**空格**判「该侧无变更」。原样透传 `.` 会让
   冲突分组与 discard 意图判定全线错位（对拍测试实测抓到的真实差异）。
3. **v2 记录类型与字段数**（`-z` 形态，路径恒为记录**最后一个**字段）：

   | 前缀 | 含义 | XY 与 path 之间的字段数 |
   | --- | --- | --- |
   | `1 ` | 普通变更 | 6（sub / mH / mI / mW / hH / hI） |
   | `2 ` | rename / copy | 7（多一个 `X<score>`），**下一条记录是 old** |
   | `u ` | unmerged | 8（sub / m1 / m2 / m3 / mW / h1 / h2 / h3） |
   | `? ` | 未跟踪 | 0 |

   **rename 顺序与 v1 相反**：v1 行是 `old -> new`，v2 `-z` 是 `new` 后紧跟 `old`。
   **unmerged 是独立记录类型**（v1 只是 XY 里带 `U`）；漏处理会让冲突文件整条消失
   （历史缺陷：`_ => continue` 在 WSL/SSH 链路丢弃 `UU`）。
4. **`branch.ab` 是 ahead/behind 的唯一来源**（`+ahead -behind`）。**无 upstream 时整行缺失**
   ⇒ `(0, 0)`，不是错误。口径与 `rev-list --left-right --count` 一致（实测 `2 1` ↔ `+1 -2`）。
5. **仓库探测不单独成命令。** `status --porcelain=v2` 非仓库时 exit 128，`rev-list` 同理 ——
   那是「问一次 git 给状态，它拒绝回答」的同一个答案。`GitTransport::is_git_repo` 保留
   （watcher 挂载判定 / `ensure_git_repo` 守卫 / `tree_read` 的 gitignore 分支），
   但**不得出现在读快照路径上**。
6. **`normalize_current_branch` 是 detached / unborn 渲染的唯一出口。**
   `(detached)` 与空 ⇒ `"HEAD"`（进快照的那份，前端契约）。`sync` 要的「真实分支名」
   是**另一件事**（`fetch origin HEAD` 无意义 ⇒ detached 必须报错），两者不可混用。
7. **worktree 的 `branch` 必须剥 `refs/heads/` 前缀。** 前端 `filterWorktreeBranches` 用
   `wt.branch` 做集合排除（「已被某个 worktree 占用的分支不能切」），带前缀就永远排除不掉。
8. **worktree 路径归一 = 身份渲染**（红线 12），唯一实现在
   `layout::normalize_worktrees`（调 `CheckoutPath::resolve` → `identity()`）。
   Local 的 `canonicalize` 是阻塞 fs ⇒ 调用方必须已在阻塞池内（红线 3）。
9. **脚本形态属于 transport，不属于调用方。** 合并往返是**跨传输取数**手段，必须与
   `run_git` 共享执行细节（shell 选择 / `cd` / 只读 env / 错误分类）。调用方直接调
   `core::exec::collect_script` 会绕过 `GitTransport` ⇒ 测试替身测不到该路径，
   且「git 怎么跑」出现第二处事实源。`run_git_script` 的**默认实现返回 `Err`**：
   不声明支持的 impl 显式报错，不静默降级成空数据。
10. **``（ASCII RS）分隔脚本输出块。** 分支名可以合法地含空格，路径可以含换行；
   而 refname 规则（`git-check-ref-format`）**禁止控制字符** ⇒ `` 不可能出现在
    前两块的键值里。与 §8「能用 `-z` 就用 `-z`」同一原则：用不可能出现在数据里的分隔符。
11. **平台分派只有一个点**：Local 走 git2（`printf` 在 Windows `cmd /C` 下不可用），
    WSL/SSH 走脚本。**不得**为了统一而在 Windows 上模拟 `printf`（红线 10）。

### 4. Validation & Error Matrix

| 场景 | 期望 | 风险 |
| --- | --- | --- |
| 干净仓库 | entries 空、branch 正确 | — |
| staged + worktree 修改并存 | XY 两字符各自正确 | `.` 未归一 ⇒ 前端按空格判定失败 |
| rename（含空格路径） | `renamed_from` = old，`path` = new | v2 顺序反转，按 v1 顺序取会拿反 |
| unmerged（`u` 记录） | 出现在变更列表，`status = Modified`，XY = `U/U` | 漏处理 ⇒ 冲突文件整条消失 |
| `?? dir/` 折叠目录 | `is_dir = true`，路径无尾斜杠 | 前端不再用尾斜杠判目录（G1） |
| 无 upstream | `(0, 0)`，**不报错** | 当成错误会让徽标消失 |
| detached HEAD | `branch = "HEAD"` | 三种归一值会让 `snap.branch !== prevBranch` 永远为真 |
| unborn（空仓库） | `branch` = 分支名，entries 空 | — |
| 非仓库 | `status` / `ahead_behind` ⇒ `Err`；`get_git_info` ⇒ `Ok(None)` | 把「不是仓库」编码成错误 ⇒ 非 git 目录留假故障红字 |
| 远端脚本失败 | `run_git_script` 上浮错误 | 静默返回空 ⇒ 「远程项目没分支」无从排查 |

### 5. Good / Base / Bad Cases

- Good：打开远程项目 → git info 1 次往返（19ms）+ status 1 条（9.8ms）→ 全链路 3 条命令。
- Base：Local 项目 → git2 零进程，比脚本更快。
- Bad：为了「统一」把 Local 也改成脚本 —— Windows 上 `printf ''` 不可用，
  且凭空多出两次进程启动。

### 6. Tests Required

- **对拍（核心）**：`parsers::work_status_v2::tests::differential_*` —— 同一仓库、同一时刻，
  v1 解析与 v2 解析产出**逐字相同**的 `FileChange`。覆盖：干净 / staged+worktree /
  untracked+折叠目录 / rename / 空格与非 ASCII 路径 / deleted / unmerged。
- **两条取数路径对拍**：`operations::info::tests::local_git2_and_script_paths_produce_the_same_layout`
  —— Local git2 与脚本路径产出相同 `RepoLayout`（分支去重、`refs/heads/` 剥前缀、
  主工作树剔除、detached 归一，任一侧改错即红）。
- **纯函数直测**：`branch.ab` 缺失 ⇒ `(0,0)`；`normalize_current_branch` 三分支；
  `merge_branch_lists` 去重规则；`parse_worktree_porcelain` 的 HEAD / branch / detached。
- **既有回归不许改断言**：worker 的「快照 entries 与 porcelain 真值逐条一致」
  必须保留（真值走 v1，独立于被测的 v2）。

### 7. Wrong vs Correct

#### Wrong
```rust
// 三条顺序命令 = 三个时刻，快照可以自相矛盾
let entries = parse_porcelain(&run(&["status", "--porcelain"]).await?);
let branch = run(&["rev-parse", "--abbrev-ref", "HEAD"]).await?;   // 中间可能已切分支
let (ahead, behind) = run(&["rev-list", "--left-right", "--count", ...]).await?;

// v2 的 '.' 原样透传 ⇒ 前端按空格判「该侧无变更」全线错位
index_status: Some(x as char),

// 每个 worktree 再跑 2 条 rev-parse —— 数据就在 worktree list 输出里
for name in repo.worktrees()? { run(&["-C", path, "rev-parse", "HEAD"])?; }

// 绕过 transport 直接调 exec ⇒ 测试替身测不到这条路径
crate::core::exec::collect_script(&target, script, ..).await?;
```

#### Correct
```rust
// 一次调用 = 一份一致快照
let status = parse_work_status_v2(&run(&["status", "--porcelain=v2", "-z", "--branch"]).await?);

// v2 '.' → v1 ' '（entry 模块单点归一）
let x = if x == b'.' { b' ' } else { x };

// worktree list 已含 HEAD 与 branch
let raw = parse_worktree_porcelain(&output);

// 脚本经 transport（共享执行细节，替身可覆盖）
let output = transport.run_git_script(&script, work_dir).await?;
```

## 17. git 脚本的 shell 方言 + 夹具的配置密闭性（2026-12-09）

两条契约来自同一次事故：v1.0.15 的 CI，3 条 git 用例在 ubuntu / windows 全红、macOS 红 1 条。
两者都不是「CI 环境差」，而是**代码读了它没有声明的输入**（shell 方言 / 机器 git 配置）。

### 17.1 脚本方言 = POSIX sh；没有 POSIX shell 的平台必须拒绝

`GitTransport::run_git_script` 的脚本会被两种 shell 执行：Local POSIX 的 `sh -c`（Ubuntu 上是
**dash**）与 WSL / SSH 的 `bash -lc`。因此：

- **只允许 POSIX 构造**。反例：`printf '\x1e'` —— `\xHH` 是 bash 扩展，dash 会原样输出 4 个
  字符，脚本于是「成功」却不含分隔符。正解：从解析侧的 `BLOCK_SEPARATOR` 派生 POSIX 八进制
  `printf '\036'`（同一字符只有一处事实源，脚本侧只换编码）。
- **没有 POSIX shell 的平台必须拒绝**（Windows Local = `cmd /C`）：`cmd` 不认 `;` / `printf`，
  脚本会退化成一条错误命令，而退出码来自末尾的 `|| true` ⇒ 0 —— 静默的成功比失败更难查。
  判据走平台能力查询 `platform::shell_launch::posix_sh()`，不在业务模块里写 `#[cfg]`（红线 10）。

| 环境 | shell | `printf '\x1e'` | `printf '\036'` |
| --- | --- | --- | --- |
| Ubuntu（Local 脚本路径 / WSL） | dash | 原样输出 `\x1e`，无分隔符 | RS ✓ |
| macOS / SSH | bash | RS ✓ | RS ✓ |
| Windows Local | cmd | 整条脚本不可执行 | 整条脚本不可执行（`run_git_script` 已拒绝） |

护栏：

- `operations::info::tests::repo_layout_script_emits_a_posix_octal_separator` —— 形状判据，
  在 macOS 开发机（`sh` = bash）上也能拦住回归；
- `operations::info::tests::local_git2_and_script_paths_produce_the_same_layout`（`#[cfg(unix)]`）
  —— Linux CI 上由 dash 真跑，是真正的执行级证明；
- `operations::info::tests::local_script_path_is_refused_without_a_posix_shell`（`#[cfg(windows)]`）
  —— 把「跳过」变成「断言契约」。

### 17.2 夹具的 git 必须跑在密闭配置环境里

`tempdir()` 隔离文件系统，**不隔离 git 配置**。同一份夹具在 macOS 上建出 `main`、在 CI 上建出
`master` —— 因为 Xcode 命令行工具在系统 gitconfig 里写着 `init.defaultBranch=main`。

规则：**夹具 spawn 的 git 一律经 `common::testing` 的密闭入口**：

| 入口 | 场景 |
| --- | --- |
| `git_fixture(dir, args)` | 同步 + 断言成功，返回原始 stdout（建仓 / 造状态） |
| `exec_git_fixture(dir, args)` / `exec_git_fixture_blocking(dir, args)` | 返回原始 `ExecOutput`（预期失败的命令：merge 冲突、`config --get` 取不到值） |

密闭环境只有一处定义（`hermetic_git_env`）：`GIT_CONFIG_NOSYSTEM=1`、`GIT_CONFIG_GLOBAL=<不存在
的路径>`、`GIT_ATTR_NOSYSTEM=1`、`GIT_TERMINAL_PROMPT=0`。仓库自己的 `.git/config` 仍然生效 ——
夹具正是靠它钉 `user.*` / `core.autocrlf`（红线 11）。

**仍需显式声明的**：分支名。夹具里的 `git init` / `git init --bare` 一律带 `-b main`；不传就等于
「让 git 的内置默认值决定」，而那正是本条事故的形态。

护栏：`common::testing::tests::git_fixture_does_not_see_ambient_config`（macOS 上不带密闭环境
必然红）。

## blame 读路径（编辑器行尾作者注释的数据源）

命令 `get_file_blame(workspace, file_path)`（`git/commands/history.rs`，红线 6 只做校验 + 调度）
→ `common/git/operations/blame.rs` → `common/git/parsers/blame.rs`。

**argv 固定**：`git blame --line-porcelain -- <repo-relative path>`。

- **必须 `--line-porcelain`**：普通 `--porcelain` 只在首次出现时输出提交元数据，后续行复用上下文，
  解析器要维护跨记录状态机；line 形态让「一条记录 = 一行」的结构由 git 保证。
- **禁止 `-w` / `-M` / `-C`**：它们改变归属判定，会让编辑器里的「谁写的这行」与用户自己跑
  `git blame` 得到不同答案。要支持「移动/复制检测」是一次产品决策，不是解析细节。
- **禁止自造 diff 推导**：blame 归属不是 diff 行映射（新行在 HEAD 里不存在，无法归属）。
- 路径必须已过 `validate_repo_relative_path`（红线 8），工作目录是该 **Workspace 单元**的根。

**「无归属」不是错误**：未跟踪文件、unborn HEAD、路径不在 HEAD 树内时 git 非零退出。operation 按
`NO_BLAME_PATTERNS`（`no such path` / `no such ref` / `unknown revision` / `has no commits yet` /
`fatal: not a git repository`）返回 **空 Vec**；`ErrorKind::{Auth, AuthSsh, Network, Ambiguous}` 与
任何未登记 stderr **必须上浮** —— 把「SSH 掉线」静默显示成「这行没有作者」是本域最坏的失败形态。
判据顺序是「先按错误分类判否，再看 stderr 子串」。

**无缓存**：blame 依赖 HEAD 树与工作区文件身份，缓存键要把两者都纳入才正确；当前按「干净文件打开 /
写操作事件」重拉一次，实测足够。要做缓存时先补输入指纹（与 §5 diff 缓存同一纪律），不要让前端持有
跨挂载缓存。

**测试锚点**：`parsers/blame.rs` 的 `tests`（多提交 / 缺 summary / 缺 author 丢弃 / 畸形头 / 截断
收口 / 空输出 / 升序去重）、`operations/blame.rs` 的 `tests`（argv 精确形态 / 无归属降级 / 鉴权与网络
上抛 / 畸形输出隐藏）。变异基线：把 `self.author?` 改成 `unwrap_or_default()` 必红。


## Git 日志面板查询（`operations/log_query.rs`）

底部 Git 日志面板使用 4 个独立命令（`git/commands/history.rs`，只做 `resolve_workspace_target` +
调度，红线 6；均已注册进 `lib.rs::neeko_invoke_handler!`）：

| 命令 | 返回 | 说明 |
| --- | --- | --- |
| `get_git_ref_tree(workspace)` | `GitRefTree` | `for-each-ref` 一次列 `refs/heads` / `refs/remotes` / `refs/tags`（含 `%(upstream:short)` 供工具栏显示上游）+ `branch --show-current`；过滤 `refs/remotes/*/HEAD`（`%(refname:short)` 会把它缩成 remote 名，必须按完整 refname 判）；三组按名称排序 |
| `query_commit_log(workspace, query: CommitLogQuery)` | `CommitLogPage` | 过滤 + 分页 + 总数（`rev-list --count` 与 `log` 共用同一组过滤参数）；`ref_scope` 支持 `all`/`local`/`remote`（映射 `--all`/`--branches`/`--remotes`，与 `revision` 互斥） |
| `get_git_log_filter_options(workspace, revision?)` | `CommitLogFilterOptions` | 作者唯一列表（`git log --format=%an`）、当前 git 用户（`user.name` 回落 `user.email`）与顶层目录 `paths`（`ls-tree -d --name-only`） |
| `get_commit_branches(workspace, commit_hash)` | `Vec<String>` | `branch --all --contains <hash> --format=%(refname:short)`，去重、剔除 `HEAD` / `*/HEAD` |

**契约与安全校验**：

- 全部 git 调用走 `GitTransport::run_git`（参数数组，无 shell 拼接；Local/WSL/SSH 同路径，红线 1/2）；
- `validate_query_inputs` 纯函数：`revision` 去空白、空→`HEAD`、拒绝 leading `-` / 空白 / 控制字符；
  `search`/`author`/`since`/`until` 拒绝控制字符；`path` 走 `path_guard` 词法校验，`query_commit_log`
  再按 `transport.exec_target()` 调 `validate_repo_relative_path`（红线 8 canonical containment）；
  `limit` clamp `1..=MAX_LOG_PAGE_SIZE(100)`（红线 4 IPC 预算）；
- `search` 命中 4-40 位十六进制时优先按提交号解析（`rev-parse --verify --quiet <q>^{commit}`），并用
  `merge-base --is-ancestor <hash> <revision>` 判定可达；不可达返回空页；解析失败/非 hex 回落到
  `--grep=<search> --fixed-strings --regexp-ignore-case`。hash 命中时忽略其他过滤（单提交结果，
  `total=1 / has_more=false`）；
- 空仓库（`does not have any commits yet`）返回空页，不作为错误；
- 既有 `get_commit_log` 契约保持不变（Git Control History tab 继续使用）。

**测试锚点**：`operations/log_query/tests.rs`（参数构建顺序与 clamp、非法输入拒绝、hex 判定、
ref tree 分组/过滤/排序、branches 去重、临时仓库真实 git 的过滤/分页/总数/hash 搜索/ref tree).

## 相关文件

- `src-tauri/src/common/git/workspace_ref.rs` — Workspace身份（`WorkspaceRef` / `Checkout` / key 契约）
- `src-tauri/src/common/git/checkout_path.rs` — 路径身份唯一入口（identity / exec 双渲染 + I1/I2/I3）
- `src-tauri/src/platform/path_identity/` — 身份字母表的平台渲染规则（红线 10）
- `src-tauri/src/common/git/path_guard.rs` — 工作树路径与仓库内相对路径的**校验**（归一不在此）
- `src-tauri/src/common/git/refs.rs` — refs 分类纯函数
- `src-tauri/src/common/git/parsers/` — `work_status_v2`（读路径唯一入口）/ `layout`（仓库结构）/ `branch_name`（detached 归一唯一出口）/ `entry`（XY → FileStatus 唯一映射）/ `status`（v1，仅对拍与真值对照）/ `numstat` / `commit` / `quoting`（C 转义唯一解码点）
- `src-tauri/src/common/git/cache/` — `get_cached_worktree_diff` / `capture_diff_input_fingerprint` / `DiffInputFingerprint` / LRU diff 缓存
- `src-tauri/src/common/git/status_worker/` — status 快照唯一计算路径（含折叠 untracked 目录内容摘要 `collapsed_probe.rs`）
- `src-tauri/src/git/services/status.rs` — 单元 status 读接口与挂载编排（`read_workspace_status` / `activate` / `wait_status_fresh`）
- `src-tauri/src/common/file/watcher/manager/` — 按单元挂载的资源注册表（`watchers` / `snapshots` 主键 = `WorkspaceRef::key()`）
- `src-tauri/src/common/file/watcher/git_meta/` — 单元 git 元数据监听（HEAD / index / `refs/**` / `packed-refs`）。macOS 上运行期可并入主 watcher（见上方「生产者」注），模块本身仍是独立流的实现与分类纯函数所在
- `src-tauri/src/common/file/watcher/manager/git_meta_merge.rs` — 「是否把 git 元数据并入主流」的判定（平台能力 + gitdir 位置 + exclusion + 回滚开关）与回调构造
- `src-tauri/src/common/git/operations/` + `local/` — `get_commit_log` / `get_stash_list` / `get_stash_files` / `get_file_diff` / `status_porcelain`
- `src-tauri/src/git/commands/` + `src-tauri/src/lib.rs` — 命令透传与注册
- `src-tauri/src/git/events.rs` + `src/shared/events.ts` / `src/shared/types/git.ts` — 长操作输出事件的常量与 payload 双端单一源（红线 5）
- `src/features/git/hooks/useGitConsoleBridge.ts` — 事件 → Console tab 的 app 级路由（面板关闭也收流）
- `src/features/git/components/diff/useDiffData.ts` — 前端无状态 diff 消费者（git-status-diff / file-changed / 手动刷新驱动重拉）