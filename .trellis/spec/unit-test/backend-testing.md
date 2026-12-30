# 后端测试

> Tauri 后端的 Rust 单元测试模式。

---

## 环境搭建

### 添加开发依赖

在 `src-tauri/Cargo.toml` 中：

```toml
[dev-dependencies]
tempfile = "3"
```

### 运行测试

```bash
cd src-tauri
cargo test                    # 所有测试
cargo test agent              # 匹配 "agent" 的测试
cargo test -- --nocapture     # 显示 println 输出
cargo test -- --test-threads=1  # 顺序执行（文件系统测试需要时）
```

---

## 测试纯逻辑（P0）

### `agent/manager.rs` —— AgentManager

零外部依赖，纯内存逻辑：

```rust
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn new_manager_has_default_agents() {
        let manager = AgentManager::new();
        let agents = manager.get_agents();
        assert!(!agents.is_empty());
        assert!(agents.iter().any(|a| a.id == "claude-code"));
    }

    #[test]
    fn add_custom_agent() {
        let mut manager = AgentManager::new();
        let initial = manager.get_agents().len();

        manager.add_agent(AgentConfig {
            id: "test-agent".into(),
            name: "Test".into(),
            command: "test".into(),
            args: vec![],
            env: HashMap::new(),
            icon: None,
            enabled: true,
        });

        assert_eq!(manager.get_agents().len(), initial + 1);
        assert!(manager.get_agent("test-agent").is_some());
    }

    #[test]
    fn remove_agent() {
        let mut manager = AgentManager::new();
        manager.add_agent(AgentConfig {
            id: "temp".into(),
            name: "Temp".into(),
            command: "temp".into(),
            args: vec![],
            env: HashMap::new(),
            icon: None,
            enabled: true,
        });

        manager.remove_agent("temp");
        assert!(manager.get_agent("temp").is_none());
    }

    #[test]
    fn get_nonexistent_agent_returns_none() {
        let manager = AgentManager::new();
        assert!(manager.get_agent("nonexistent").is_none());
    }
}
```

### 共享类型（`*/types.rs` / `common/types.rs`）—— Serde 往返测试

验证序列化/反序列化的正确性，特别是枚举：

```rust
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json;

    #[test]
    fn file_status_serde_roundtrip() {
        let statuses = vec![
            FileStatus::Modified,
            FileStatus::Added,
            FileStatus::Deleted,
            FileStatus::Renamed,
            FileStatus::Untracked,
        ];
        for status in statuses {
            let json = serde_json::to_string(&status).unwrap();
            let back: FileStatus = serde_json::from_str(&json).unwrap();
            assert_eq!(format!("{:?}", status), format!("{:?}", back));
        }
    }

    #[test]
    fn auth_method_password_serialization() {
        let auth = AuthMethod::Password("secret".into());
        let json = serde_json::to_string(&auth).unwrap();
        assert_eq!(json, r#"{"Password":"secret"}"#);

        let back: AuthMethod = serde_json::from_str(&json).unwrap();
        matches!(back, AuthMethod::Password(s) if s == "secret");
    }

    #[test]
    fn view_mode_terminal_serializes_as_string() {
        let mode = ViewMode::Terminal;
        let json = serde_json::to_string(&mode).unwrap();
        assert_eq!(json, r#""Terminal""#);
    }

    #[test]
    fn view_mode_diff_serializes_as_object() {
        let mode = ViewMode::Diff { file_path: "src/main.rs".into() };
        let json = serde_json::to_string(&mode).unwrap();
        assert!(json.contains("Diff"));
        assert!(json.contains("src/main.rs"));
    }

    #[test]
    fn session_store_defaults_for_missing_fields() {
        // 模拟加载缺少新字段的旧 sessions.json
        let json = r#"{
            "projects": [],
            "active_project_id": null,
            "last_updated": "2024-01-01T00:00:00+00:00"
        }"#;
        let store: SessionStore = serde_json::from_str(json).unwrap();
        assert!(store.wsl_entries.is_empty());      // #[serde(default)]
        assert!(store.remote_entries.is_empty());    // #[serde(default)]
        assert!(store.sidebar_width.is_none());      // #[serde(default)]
    }
}
```

---

## 使用文件系统的测试（P1）

### `project.rs` —— ProjectManager

需要真实目录。使用 `tempfile::TempDir`：

```rust
#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn add_project_from_valid_path() {
        let tmp = TempDir::new().unwrap();
        let mut pm = ProjectManager::new();

        let project = pm.add_project(tmp.path().to_path_buf(), None, None).unwrap();

        assert_eq!(pm.list_projects().len(), 1);
        assert_eq!(project.path, tmp.path().to_string_lossy());
    }

    #[test]
    fn add_project_nonexistent_path_fails() {
        let mut pm = ProjectManager::new();
        let result = pm.add_project("/nonexistent/path/xyz".into(), None, None);
        assert!(result.is_err());
    }

    #[test]
    fn remove_project_by_id() {
        let tmp = TempDir::new().unwrap();
        let mut pm = ProjectManager::new();
        let project = pm.add_project(tmp.path().to_path_buf(), None, None).unwrap();

        pm.remove_project(&project.id);
        assert!(pm.list_projects().is_empty());
    }

    #[test]
    fn rename_project() {
        let tmp = TempDir::new().unwrap();
        let mut pm = ProjectManager::new();
        let project = pm.add_project(tmp.path().to_path_buf(), None, None).unwrap();

        pm.rename_project(&project.id, "new-name").unwrap();
        assert_eq!(pm.get_project(&project.id).unwrap().name, "new-name");
    }
}
```

### `session/manager.rs` —— StorageManager

使用临时目录测试持久化：

```rust
#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn test_storage() -> (TempDir, StorageManager) {
        let tmp = TempDir::new().unwrap();
        let manager = StorageManager::with_dir(tmp.path().to_path_buf()).unwrap();
        (tmp, manager)
    }

    #[test]
    fn save_and_load_session_roundtrip() {
        let (_tmp, manager) = test_storage();
        let session = SessionStore { /* ... */ };

        manager.save_session(&session).unwrap();
        let loaded = manager.load_session().unwrap();

        assert!(loaded.projects.is_empty());
    }

    #[test]
    fn save_and_load_config_roundtrip() {
        let (_tmp, manager) = test_storage();
        let config = serde_json::json!({ "fontSize": 16, "diffMode": "split" });

        manager.save_config(&config).unwrap();
        let loaded = manager.load_config().unwrap();

        assert_eq!(loaded["fontSize"], 16);
        assert_eq!(loaded["diffMode"], "split");
    }
}
```

---

## 测试 Git 操作（P2）

### `common/git/` —— 使用真实临时仓库

**不要 mock git2。** 创建真实的临时 git 仓库——操作快速且测试更准确。

### 辅助函数：创建测试仓库（确定性）

**必须使用确定性测试仓库**（见 `src-tauri/AGENTS.md` 红线 11「换行边界」）：Windows 上 git 默认
`core.autocrlf=true`，会把 stash/checkout/discard 等 git 写操作落盘的工作区内容转成 CRLF，
导致字节级内容断言在 Windows CI 必挂。双保险 = 仓库级 `core.autocrlf=false` + 提交
`.gitattributes * -text`。

集成侧统一收敛到 `tests/unit/support.rs::TestRepo`（git2 创建）：

```rust
#[path = "unit/support.rs"]
mod support;

fn create_test_repo() -> (TempDir, Repository) {
    // 确定性测试仓库：autocrlf=false + 提交 `.gitattributes * -text`，见 support.rs 头注释
    support::TestRepo::init().into_parts()
}
```

lib 侧（`operations.rs::init_repo`）用 CLI 收敛到同一套钉死（`git config core.autocrlf false`
+ 写入并提交 `.gitattributes`）。断言工作区字节一律走行尾无关比较（`support::assert_content_eq` /
`assert_worktree_eq`），或优先在 git 归一化视图（status/diff）上断言。

### 辅助函数：夹具的 git 必须密闭

**夹具 spawn 的 git 不得读本机的 system / global 配置** —— 否则夹具的形态随机器漂（实测：
macOS 的系统 gitconfig 写着 `init.defaultBranch=main`，CI 上是 `master`，同一份夹具本地绿、CI 红）。

| 入口（`common::testing`） | 场景 |
| --- | --- |
| `git_fixture(dir, args)` | 同步 + 断言成功，返回原始 stdout |
| `exec_git_fixture(dir, args)` / `exec_git_fixture_blocking(dir, args)` | 返回原始 `ExecOutput`（预期失败的命令） |

分支名不是「环境」，是夹具的输入：`git init` / `git init --bare` 一律带 `-b main`。
完整契约与护栏见 `.trellis/spec/backend/git-domain.md` §17。

```rust
#[cfg(test)]
mod tests {
    use super::*;
    use git2::{Repository, Signature};
    use tempfile::TempDir;
    use std::fs;

    #[test]
    fn get_git_info_on_clean_repo() {
        let (tmp, _repo) = create_test_repo();
        let info = get_git_info(tmp.path()).unwrap();

        assert!(info.is_clean);
        assert!(info.changed_files.is_empty());
        assert!(!info.current_branch.is_empty());
    }

    #[test]
    fn get_git_info_detects_modified_file() {
        let (tmp, _repo) = create_test_repo();
        fs::write(tmp.path().join("README.md"), "# Modified").unwrap();

        let info = get_git_info(tmp.path()).unwrap();
        assert!(!info.is_clean);
        assert!(info.changed_files.iter().any(|f| f.path == "README.md"));
    }

    #[test]
    fn create_and_list_branches() {
        let (tmp, _repo) = create_test_repo();
        create_branch(tmp.path(), "feature-1", None).unwrap();

        let info = get_git_info(tmp.path()).unwrap();
        assert!(info.branches.contains(&"feature-1".to_string()));
    }

    #[test]
    fn checkout_branch_switches_head() {
        let (tmp, _repo) = create_test_repo();
        create_branch(tmp.path(), "develop", None).unwrap();
        checkout_branch(tmp.path(), "develop").unwrap();

        let info = get_git_info(tmp.path()).unwrap();
        assert_eq!(info.current_branch, "develop");
    }

    #[test]
    fn is_git_repo_returns_true_for_repo() {
        let (tmp, _repo) = create_test_repo();
        assert!(is_git_repo(tmp.path()));
    }

    #[test]
    fn is_git_repo_returns_false_for_plain_dir() {
        let tmp = TempDir::new().unwrap();
        assert!(!is_git_repo(tmp.path()));
    }
}
```

### 测试 diff 解析（纯函数）

```rust
#[test]
fn parse_unified_diff_single_hunk() {
    let diff = r#"diff --git a/file.txt b/file.txt
--- a/file.txt
+++ b/file.txt
@@ -1,3 +1,4 @@
 line1
+added line
 line2
 line3
"#;
    let result = parse_unified_diff(diff);
    assert_eq!(result.hunks.len(), 1);
    assert_eq!(result.hunks[0].new_lines, 4);
}

#[test]
fn parse_unified_diff_empty_input() {
    let result = parse_unified_diff("");
    assert!(result.hunks.is_empty());
}
```

---

## 各模块测试策略

| 模块 | 策略 | 依赖 |
|------|------|------|
| `agent/` | 直接单元测试 | 无 |
| `common/types.rs` + `*/types.rs` | Serde 往返测试 | 无 |
| `core/project.rs`、`project/` | 使用 `tempfile` 的单元测试 | 文件系统 |
| `common/git/parsers/` | 纯函数直接测（`parse_unified_diff` 等） | 无 |
| `common/git/`（操作层） | 使用 `tempfile` + `git` 的真实临时仓库 | 文件系统、git |
| `session/manager.rs` | 使用临时目录的单元测试 | 文件系统 |
| `terminal/` | **跳过** —— 必要时提取纯函数 | PTY、线程、Tauri 事件 |
| `remote.rs` | **跳过** —— 需要真实 SSH 服务器 | SSH、线程、Tauri 事件 |
| `watcher.rs` | 可选的集成测试（临时目录 + 文件写入） | notify、Tauri 事件 |
| `lib.rs` | 测试内部 Manager，不测试命令包装 | Tauri State |

---

## 关键约定

### 测试模块位置

测试文件统一放在 `tests/unit/` 目录下，通过 `tests/unit.rs` 入口文件引用：

```
tests/
├── unit.rs                  # 入口文件，引用各模块测试
└── unit/
    ├── agent_test.rs
    ├── state_test.rs
    ├── git_test.rs
    ├── project_test.rs
    └── storage_test.rs
```

`tests/unit.rs` 使用 `#[path]` 属性引用子目录中的测试文件：

```rust
#[path = "unit/agent_test.rs"]
mod agent_test;
#[path = "unit/git_test.rs"]
mod git_test;
```

测试文件通过 `use neeko_lib::module_name` 导入被测试模块（要求模块在 `lib.rs` 中声明为 `pub mod`）：

```rust
use neeko_lib::agent::AgentManager;
use neeko_lib::state::AgentConfig;
```

### 测试命名

```rust
#[test]
fn <函数或方法>_<场景>_<期望行为>() { ... }

// 示例：
fn add_project_valid_path_returns_project() { ... }
fn add_project_nonexistent_path_fails() { ... }
fn get_agent_nonexistent_returns_none() { ... }
```

### 断言

使用具体的断言：

```rust
// 推荐：具体断言
assert_eq!(result.len(), 3);
assert!(result.is_err());
assert!(list.contains(&"item".to_string()));

// 避免：模糊断言
assert!(result.len() > 0);  // 使用 assert!(!result.is_empty())
```

### 异步与时间：禁止真实时钟等待

**禁止**在单测里用真实时钟等待结果：`thread::sleep` / `tokio::time::sleep` /
`recv_timeout` / `tokio::time::timeout` 都是**采样**而不是证明 ——
`timeout(200ms, rx.recv())` 只说明「200ms 内到了」，说明不了「逻辑正确」；满载时阈值小于
调度抖动就假红，且每处等待都把 CI 时长绑在常量上。护栏 `check_rust_test_wall_clock_waits`
按 ratchet 台账拦截（新文件零容忍、旧文件只许缩小）。

按等待来源选择确定性推进：

| 等待形态 | 确定性替代 |
| --- | --- |
| 等后台任务把结果写进 channel | 用**完成同步**（如 `check_and_wait`）返回后 `try_recv`；或让用例自己 `send`，直接 `recv().await` |
| 等 spawn 的任务先进入挂起态 | `tokio::task::yield_now().await`（单线程 runtime 下单次让出即到 park 点） |
| 定时器 / debounce / 租约到期 | `#[tokio::test(start_paused = true)]` + `tokio::time::advance(...)`（`test-util` 已在 dev-dependencies 启用） |
| 时间戳先后（毫秒分辨率） | 注入时钟或改用单调序号，不靠 `sleep(2ms)` 错开毫秒 |
| 真实进程 / PTY / 网络 | 属集成测试：标 `#[ignore]`，或把「收到事件后的处理逻辑」抽成同步函数直接测 |

**否定断言**：完成同步返回后 `try_recv().is_err()` 是完整证明；不要用固定 `recv_timeout`
「赌它不会来」。确实需要真实观察窗的（如协议关闭顺序）属于集成/协议测试，加
`// @wall-clock-ok` 并写明理由。

---

## 变异验证（红-绿可信度）

「改坏 → 变红 → 还原」是判据质量的唯一证据。但它有一步会**删掉未提交的工作**，必须按下面的协议做。

### 唯一安全的协议

```bash
cp <file> /tmp/<basename>.$(date +%s).bak   # ① 先做内容快照（还原的唯一来源）
# ② 改坏：只改动到「必须让目标判据红」的最小一处
cargo test --lib <判据所在模块>              # ③ 确认红，并记录变红的判据名
cp /tmp/<...>.bak <file>                    # ④ 用快照还原（不是用 git）
cargo test --lib <模块>                      # ⑤ 复跑确认绿
```

### 禁手：`git checkout` / `git restore` / `git stash`

三者取的是 **index / HEAD**，不是「你改坏前的磁盘内容」。在本仓库的常态（同一工作树里有大量未提交改动）下，用它们「还原」等于把作者的未提交改动一起删掉。

**事故（2026-11-01）**：一次 review 的变异验证用 `git checkout <path>` 还原，抹掉了 `agent/team/manager.rs`（2600 行、关闭两相位 + `TaskRef` 复合键）与一份 hook 模板的改动；靠另一条流程留下的 `/tmp/*.bak` 才恢复，全量测试 2750 通过。代价是不必要的，且不报警 —— `git checkout` 成功、退出码 0。

### 派单时必须写进指令

把「还原只许用内容快照；禁止 `git checkout` / `git restore` / `git stash`」写进任何允许改坏代码的派单。**默认禁止**：review / check 类任务只读，变异验证由作者在隔离副本（`git worktree` 或 `cp -r`）里做。

---

## 常见错误

### 1. 不使用 `tempfile` —— 硬编码路径

```rust
// 错误 —— 在其他机器上失败，留下垃圾文件
let path = "/tmp/test-project";
fs::create_dir_all(path).unwrap();

// 正确 —— 自动清理，每个测试唯一
let tmp = TempDir::new().unwrap();
```

**路径敏感 API 的额外一刀（红线 13）**：夹具路径一旦进 `Path` / `PathBuf` 语义
（`is_absolute()`、`canonicalize()`、存在性判定），`/tmp/…`、`/opt/…`、`/home/…` 这类字面量就变成
平台相关的错误源：Windows 上无盘符前缀 ⇒ `is_absolute()` 恒 false，“绝对路径生效”的用例
会静默走回退分支（本地绿、Windows CI 红）。夹具一律由 `tempdir()` 推导，且返回 `TempDir`
本身让调用方持有 —— 只拿 `.path()` 的字符串、随即 drop，路径在断言期间就不存在了。

```rust
// 错误 —— Windows 上 `PathBuf::from("/tmp/db").is_absolute()` 为 false
let dir = resolve_db_dir(Some("  /tmp/neeko-db-dev  "), fallback);

// 正确 —— 平台绝对路径，且夹具活着
let (tmp, expected) = fixture("db-dev");               // tmp.path().join("db-dev")
let padded = format!("  {}  ", expected.display());
assert_eq!(resolve_db_dir(Some(&padded), fallback), expected);
```

回归：`common::paths::tests`（`NEEKO_DB_DIR` 覆写）、`.trellis/spec/backend/dap-domain.md` 反例表。

**一行替代物**：需要「平台绝对、不必存在」的路径时用 `common::testing::abs_fixture(label)`
（返回 `(TempDir, PathBuf)`，目录活着）。判据故意不做静态检查 —— 实测「POSIX 字面量 +
路径敏感 API 共现」在仓库有 8 处命中且**全部合法**（名字分类器、纯字符串拼接、身份渲染测试）。

### 2. 测试间存在依赖

每个测试必须独立。不要依赖测试执行顺序或共享的可变状态。

### 3. 直接测试 Tauri 命令包装

`lib.rs` 中的命令函数需要 `State<AppStateWrapper>`，而这需要 Tauri 运行时。改为测试内部 Manager 方法：

```rust
// 错误 —— 需要 Tauri 运行时
fn test_add_project_command() {
    add_project("path".into(), None, None, state, app_handle);
}

// 正确 —— 直接测试 Manager
fn test_add_project() {
    let mut pm = ProjectManager::new();
    pm.add_project(path, None, None).unwrap();
}
```

### 4. mock git2

```rust
// 错误 —— 复杂的 mock 设置，不能测试真实行为
let mock_repo = MockRepository::new();

// 正确 —— 真实临时仓库，快速且准确
let (tmp, repo) = create_test_repo();
```

### 5. 对工作区换行做字节级精确断言（Windows CI 必挂）

```rust
// 错误 —— Windows 上 git 默认 autocrlf=true 会把 git 写操作落盘的内容转成 CRLF，
// 此处断言 `\n` 在 Windows CI 必然失败（回归：git_test::stash_apply_restores_changes_keeps_entry）
let content = std::fs::read_to_string(tmp.path().join("README.md")).unwrap();
assert_eq!(content, "# Stashed change\n");

// 正确 —— 用确定性测试仓库（TestRepo / init_repo）+ 行尾无关比较
support::assert_content_eq(tmp.path(), "README.md", "# Stashed change\n");

// 或优先在 git 归一化视图（status/diff）上断言（行尾天然无关）
let info = operations::get_git_info(&transport, &path).await.unwrap();
assert!(info.changed_files.iter().any(|f| f.path == "README.md"));
```

> 注意：`operations::get_git_info` 的同步版走 `core::exec` 同步桥，**禁止在 `#[tokio::test]`
> 体内调用**（`src-tauri/AGENTS.md` 红线 1）；async 测试里用 `operations::get_git_info(...).await` 版本。
> 护栏脚本 `tools/guards/checks/check_worktree_byte_assertions.py` 会检出该模式（已接入
> `pnpm lint` 与 CI）。

### 6. 对真实源事件观察者做绝对零 / 精确集合断言（Windows CI 必挂）

真实源（FS 事件 / 进程 / 时钟 / 调度）只承诺「至少一次」可达，不承诺事件集合精确。
`assert_eq!(refs.load(..), 0)` 这类跨回调绝对零断言在 Windows `ReadDirectoryChangesW` 的
目录级事件下必挂（2026-10-08 事故）；正向**首选注入合成事件**（原 `CallbackProbe::wait_reached`
已随 2026-10 解耦删除，不要再按旧名找），分类负向下沉 `units.rs` 纯函数，
生命周期负向改差分式（`assert_eq!(count, baseline)`）—— 且仅在无法下沉时才保留窗口。
完整判定表、正/反例与观察原语见 [真实源测试的确定性契约](./real-source-determinism.md)。

**成本面（2026-10 补充）**：即使断言口径合规，**也不为第三方 OS 契约建真实流**。
判据是「断言的对象属于谁」——

| 断言对象 | 做法 |
| --- | --- |
| 本仓的分类 / 过滤 / 状态机 | 下沉纯函数，或注入合成事件（**零流**） |
| OS 是否真的投递了某事件（Apple / 内核行为） | **不写测试**，那是第三方实现的既成事实 |

反例（已删除）：`git_meta` 的四个 `*_on_real_fs` 用例各建一条真实 FSEvents 流，只为验证
「notify 能把 `.git/index` 改动送到回调」。实测代价：`cargo test --lib` 期间 `fseventsd`
100% CPU、`watcher` 相关套件 48s；同逻辑改纯函数后 **0% CPU / 6.6s**。

**若确需真实流**（只在我们自己写 FFI 封装时）：串行 + 只写一次纯等待 + 优先 release
（debug 放大 ~100 倍）。详见该文件「成本约束」节。

### 7. 单元测试不得 spawn 真实外部进程

**判据**：`#[test]` / `#[tokio::test]`（**无** `#[ignore]`）里不得启动本机真实二进制
（`opencode` / `pi` / `git` 之外的 agent CLI 等）来验证「实现存在」。

**2026-10-25 事故**：`capability_probe::commands_bit_implies_list_commands_is_not_unsupported`
用 `ServeAdapter::new(vec!["opencode", "serve"])` 真起了 `opencode serve`。两个后果：

1. **孤儿进程**：serve 是进程级 `OnceCell` 单例，测试二进制退出时 tokio runtime 被丢弃、
   `child` 从未被 kill ⇒ 每跑一轮 `cargo test` 留下一个 `opencode serve`（实测累积 7 个）。
   退出收敛机制（`child_registry`）**救不了测试进程**——测试走 `std::process::exit`，
   不经过 `shutdown_background_and_exit`。
2. **判据失效**：该用例声称「覆写被删就变红」，实际判据只是 `!matches!(e, AppError::Unsupported(_))`
   —— opencode 装坏、serve 起不来、HTTP 401 全都通过。真跑进程对断言零增益。

**正解**：判据是「走不走默认实现」，用一个**不存在的二进制名**即可（spawn 失败返回 `Io`，
覆写被删则退回默认 `Unsupported`）。这与同文件里 pi 分支的写法一致、与传输无关：

```rust
const NO_SUCH_BINARY: &str = "definitely-not-a-real-binary-mention-slash";
let serve = ServeAdapter::new(vec![NO_SUCH_BINARY.into(), "serve".into()], Default::default());
let err = serve.list_commands(&config, None).await.unwrap_err();
assert!(!matches!(err, AppError::Unsupported(_)));  // 覆写仍在
```

真实往返（handshake → prompt → 文本 → turn end）由**带 `#[ignore]`** 的集成用例覆盖：
`adapter/opencode/integ.rs::serve_round_trip_streams_text_delta`、
`tests/unit/acp_test.rs::acp_opencode_real_roundtrip`。

**真机探针（常驻，`#[ignore]`，不进 CI 默认列表）**：夹具保证「逻辑自洽」，保证不了
「真实存储/协议的形态还对得上」—— 那一层只能靠真机。已沉淀两个入口，跑法见文件头：

| 入口 | 钉住什么 | 前提（缺失则跳过、不红） |
| --- | --- | --- |
| `agent/chat/adapter/pi_rpc/integ.rs::real_pi_*` | 传输层**身份形态**：会话 header 的 `id` 能恢复、文件名 stem 不能、不存在的 id 快失败且错误带 stderr | 本机 `pi` + 至少一条原项目目录仍存在的会话 |
| `conversation/adapters/opencode/tests/real_db.rs::real_opencode_*` | 真实库上的**布局判据 + 计数同源 + 合成路径** | 本机 `opencode*.db`（或 `OPENCODE_CONFIG_DIR`） |

两条硬要求（都踩过）：

- **入参必须与生产同源**。探针自己拼一个「看起来像」的 id / 路径，量到的是探针的行为，不是代码的
  行为（实际事故：把 pi 的文件名 stem 当 id 喂给 `resume()`，据此误报了一个 Block 缺陷，
  而生产读的是会话 header 的 `id`）。
- **只在真机上验，不要往夹具里搬**。夹具里两边都由我们编造，怎么写都自洽 —— 它无法回答
  「这个字符串到底是不是一个可用句柄」。

**顺带代价**：真进程用例还会把 `STARTUP_TIMEOUT`(10s) + 命令发现重试(8×250ms) 拖进单元
测试的墙钟——修掉后该用例 0.78s → 0.01s。

### 8. 对 `include_str!` 嵌入的正文做跨行断言（Windows CI 必挂）

`include_str!` 嵌进二进制的是**宿主工作区的字节**。Windows 上 `core.autocrlf=true` 的 checkout
会把 `.ts` / `.js` / `.mjs` 模板落成 CRLF，而跨行锚点里写的是 `\n` —— 本地（LF）绿、
`windows-latest` 红，报错还是一句与换行毫无关系的断言失败。

```rust
// 错误 —— 判据里混进了「clone 的换行状态」（2026-11-05 实测：
// templates_gate_child_sessions_at_a_single_registration_point 在 Windows 报
// 「pi 模板的 onStatus 包装器缺子会话门」，而模板正文一字不差）
assert!(target.template.contains("if (isChildSession(ctx)) return;\n      return handler(event, ctx);"));

// 正确 —— 断言看归一化视图（双保险的另一半在 .gitattributes：* text eol=lf）
let template = normalize_eol(target.template);   // \r\n → \n，已是 LF 时零拷贝
assert!(template.contains("if (isChildSession(ctx)) return;\n      return handler(event, ctx);"));
```

两条一起做才叫「钉住」：

1. **`.gitattributes` 钉 LF** —— 被 `include_str!` 的资产（`src-tauri/src/agent/hooks/templates/*`、
   `src/shared/events.ts` 等跨端常量）声明 `text eol=lf`。字节会被编进二进制，就不该随宿主变形。
2. **断言侧归一化** —— 旧 clone / 编辑器改写仍可能是 CRLF，测试不得因此变红。回归钉：
   `templates/tests.rs::contract_anchors_hold_for_a_crlf_materialisation`（把正文自己转成 CRLF
   再断言，与 checkout 无关地复现该形态）。

机器判据：**`check_embedded_asset_eol`** —— 解析每个 `include_str!("字面量")`，要求目标被
`.gitattributes` 里某条 `eol=lf`（或 `-text`）模式命中；非字面量目标直接判违规（无法静态
判定 = 没人检查）。

反向判据（变异验证）：删掉归一化，跨行回归钉在**任何**平台必红；删掉 `.gitattributes` 条目，
`check_embedded_asset_eol` 在本地就红（不必等 Windows CI）。与红线 11（换行边界）同族。

### 9. 进程级全局状态必须自带串行闸（只有 CI 会红）

`cargo test` 默认在**同一二进制里多线程并发**跑用例，而 `static` 全局（缓存 / 通道 / 环境变量）
是所有用例共享的。`### 2 测试间存在依赖` 说的是「不要共享可变状态」，但有些状态删不掉（进程级
缓存就是产品设计），此时**必须把「复位 + 独占」做成一次调用**，不要让每个用例自己写一行。

```rust
// ❌ 复位与持闸分离：另一个用例的复位可以落进本用例的 put 与 get 之间
reset_cache();
let hit = get_cached(&path, &sig).unwrap();   // ← 命中变 miss，Option::unwrap() panic

// ✅ 返回闸 + `#[must_use]`：调用方想丢都丢不掉，-D warnings 下编译期拦住
let _guard = reset_scan_parse_cache_for_tests();   // 持到用例结束
let hit = get_cached(&path, &sig).unwrap();
```

**2026-11-12 事故**：`conversation::scan_cache` 的 `SCAN_PARSE_CACHE` 被 11 个用例
（`scan_cache.rs` / `conversation/manager.rs` / `adapters/opencode/tests/listing.rs`）共享，
每个各用一次无返回值的 `reset_scan_parse_cache_for_tests()` 复位。
`should_cache_file_meta_by_signature` 在 `put_cached_file_meta` 之后**紧接着**断言命中，被另一条
用例的复位清掉 → `scan_cache.rs:511` `Option::unwrap()` on `None`。**本地 `pnpm test:rust` 绿、
CI `backend-coverage` 红**，差异只来自线程调度与核数 —— 这类间歇红比确定性红更贵，它训练人重跑。

修法与判据：

- 复位函数**返回** `MutexGuard` 并标 `#[must_use = "..."]`，让「拿到就丢」（`reset();`）变成
  `-D warnings` 下的编译错误；**不要**拆成 `reset()` + 调用方自己 `lock()` 两行。
- 先例（照抄即可）：`notification/boot.rs` 的 `TEST_GUARD`、`agent/hooks/targets/tests.rs` 的
  `ENV_LOCK`、`common/file/watcher/manager/lifecycle_tests.rs` 的 `REAL_FS_GUARD`。**不要引入
  `serial_test`** —— 用例很少，不值得一个 crate。
- 回归钉（变异验证：把复位改回不返回闸 → 必红）：
  `scan_cache::tests::concurrent_reset_must_not_break_a_put_then_get_pair`。
- 只给**触碰该全局的**用例加闸；纯函数用例别跟着串行化，否则白白丢掉并发。

**2026-11-12 第二例（同一族的「进程表」形态）**：`common::executor::child_registry` 是**进程级**
收敛表，`kill_all_live()` 会杀掉**任何**已登记的 `kill_tree` 子进程 —— 包括**别的用例**刚
spawn 的那个。`common/executor/local.rs` 的四个用例都会 spawn 子进程，其中一个还直接调
`kill_all_live()`，于是「谁先跑」决定了别人家的 fixture 是否被提前杀掉：包装器 + 孙进程那条
用例因此可能拿到空 stdout（或反向**假绿** —— 孙进程被别人顺手杀了，断言「已死」自然通过），
用户侧表现为「偶发红」。

两条落地（照抄即可）：

- 串行闸用 **`tokio::sync::Mutex`**（`Mutex::const_new(())` + `lock().await`）；async 用例本就
  跨 `await` 持有，`std::sync::MutexGuard` 会被 `clippy::await_holding_lock` 拒绝 —— 那不是
  误报，是真错用。同步用例用同一把锁的 `blocking_lock()`。
- **判据改成事件，不要 sleep 轮询**：包装器与孙进程都继承同一条 stdout 管道，「就绪」= 读到
  fixture 打印的一行，「收口」= 管道 EOF（两者的写端都关闭）。超时值只是**失败预算**
  （5s），不是调度窗口 —— 健康路径是毫秒级。用 `kill(pid, 0)` 轮询 + `sleep` 既慢又会把
  「zombie 未被 reap」误判成活着的竞态。变异验证：摘掉 `.with_kill_tree()` → 用例必须红。

### 10. 断言路径的字符串形态（Windows CI 必挂）

同一份文件在不同平台上有**多种合法拼法**：`canonicalize` 在 Windows 恒返回 verbatim 形态
（`\\?\C:\…`），而其他 API 会在自己那一侧归一掉它 —— 例如 `CreateSymbolicLink` 存进 reparse
点的目标就没有 `\\?\` 前缀（`read_link` 读出无前缀形态）。两边都是「那份文件」，字符串却不相等。

```rust
// ❌ Windows 恒挂：canonicalize 给 `\\?\C:\…\auth.json`，read_link 给 `C:\…\auth.json`
// （2026-11-20 CI：mirror_links_the_user_config_and_skips_missing_entries，
//   left/right 只差那个前缀）
assert_eq!(std::fs::read_link(&target).unwrap(), source.join(entry));

// ✅ 断对象：链接**解析出的**文件必须就是用户那份
assert_eq!(
    std::fs::canonicalize(&target).expect("link must resolve"),
    std::fs::canonicalize(source.join(entry)).expect("source must resolve")
);
```

同族先例（照拄即可）：`git/local/worktree.rs`、`git/operations/tests.rs`、
`git/workspace_ref.rs` 的「身份渲染必须指向同一对象」。与红线 13（夹具路径平台无关）
同一族：红线 13 管**夹具从哪来**，本节管**断言怎么比**。

判据：断言两侧都有办法归一（`canonicalize`、`Path::components`、对象级身份）时，
比对象；只在**形态本身才是被测行为**（如守住 `\\?\` 前缀、分隔符归一）时才比字符串，
且必须写明“本条就是断言该形态”。

### 11. 断言依赖未规定的遍历顺序（read_dir / 计划序，跨平台必挂）

`read_dir` 的返回顺序是**文件系统细节**（ext4 hash 序 / APFS B-tree 序各不相同），
消费它的 SUT 又常再反一次（栈式 DFS 的同层顺序 = 反 read_dir 序）—— 两层都未规定。
当被测对象的“成功数 / 解除数”取决于这个顺序时，硬编码计数就是赌本机顺序：本地绿、
CI（另一套文件系统）红。

```rust
// ❌ 2026-11-20 CI：Linux 上第 8 次失败落在第二个 ok 之前，left=2、right=3
assert_eq!(watcher.unwatched.lock().unwrap().len(), 3, "root + ok0 + ok1");

// ✅ 断不变量：降级解除的集合 ≡ 降级前成功注册的集合（drain 语义，与顺序无关）
let unwatched: HashSet<_> = watcher.unwatched.lock().unwrap().iter().cloned().collect();
let watched: HashSet<_> = /* 成功的 NonRecursive watch 集合 */;
assert_eq!(unwatched, watched);
```

同族先例：`git/operations/tests.rs` 的「断对象不断字符串形态」、§10（路径拼写）。
与它们同一条元规则：**先问被测契约是什么**——契约是“解除全部已注册”就断集合等价，
契约才是“恰好 3 个”时才能计数，且那时必须让顺序可控（自己构造清单/固定序输入），
而不是从 read_dir 间接拿顺序。确定性顺序的需求由 `WatchManifest::compute` 文档
（“同层顺序不保证”）明示，测试不得反悔它。
