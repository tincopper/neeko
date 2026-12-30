//! 跨模块共用的测试夹具与等待原语 —— **唯一实现**（`#[cfg(test)]`）。
//!
//! 等待原语（[`wait_for`] / [`wait_until`] / [`wait_until_async`]）也收在这里：
//! 有界轮询实现只保留一份，调用方只提供谓词与超时。
//!
//! 为什么夹具收在这里：同一段「StorageManager 指向 tempdir + 内存 LibraryStore」的构造原先在
//! `dap/testing.rs`、`browser/url_validator.rs`、`dap/adapter/java/backend.rs` 各写一份
//! （3 份 ⇒ 越过「重复 ≥3 必须抽象」的线）。三份里任何一份忘了改，测试就会去碰真实
//! `~/.neeko`（project auto-save 会覆盖用户数据）。收成一份后「隔离」只有一处实现。
//!
//! 路径一律由 `tempfile::TempDir` 推导，不硬编码（红线 13）。

use std::sync::Arc;
use std::time::{Duration, Instant};

use crate::app_state::AppStateWrapper;
use crate::common::file::watcher::WatcherManager;
use crate::platform::secret_store::InMemorySecretStore;
use crate::session::StorageManager;

/// 隔离的存储层（StorageManager 指向临时目录 + 内存 LibraryStore）。
///
/// 两种事件源形态的 `AppStateWrapper` 都从这里取输入 —— 「隔离」只有一处实现。
fn isolated_storage(
    tmp: &tempfile::TempDir,
) -> (StorageManager, Arc<crate::library::LibraryStore>) {
    let storage =
        StorageManager::with_dir(tmp.path().join(".neeko")).expect("fixture: storage manager");
    let store = Arc::new(
        crate::library::LibraryStore::open_in_memory().expect("fixture: in-memory library store"),
    );
    (storage, store)
}

/// 隔离的 `AppStateWrapper`：StorageManager 指向临时目录。
///
/// **严禁**用默认 `~/.neeko` —— 否则 project 的 auto-save 会覆盖用户数据。
#[must_use]
pub fn isolated_state(tmp: &tempfile::TempDir) -> AppStateWrapper {
    let (storage, store) = isolated_storage(tmp);
    // 测试永不碰真实钥匙串：组合根默认给的是 OS keychain，这里注入内存实现。
    // 否则跑一次 `linear_status` 就会读写开发者的真实凭据库。
    AppStateWrapper::new_with_deps_for_test(
        storage,
        store,
        WatcherManager::new(),
        Arc::new(InMemorySecretStore::new()),
    )
}

/// 同 [`isolated_state`]，但 **关闭 OS 文件事件源**（`PlatformWatcher::Noop`）。
///
/// 给「断言对象是本仓的编排 / 状态机」的用例用：worker 链路（挂载 → 首轮 git status →
/// 盖章 → 经端口投递）一直真实，只是不再建内核监听 —— 因此两类与断言无关的噪声消失：
/// 临时目录里无关的文件事件，以及 Windows `ReadDirectoryChangesW` 溢出时投递的空 dirs
/// `tree-changed`（见 `.trellis/spec/unit-test/real-source-determinism.md`「已落地的注入缝」）。
#[must_use]
pub fn isolated_state_without_os_watch(tmp: &tempfile::TempDir) -> AppStateWrapper {
    let (storage, store) = isolated_storage(tmp);
    AppStateWrapper::new_with_deps_for_test(
        storage,
        store,
        WatcherManager::new().without_real_fs(),
        Arc::new(InMemorySecretStore::new()),
    )
}

/// 注册一个普通项目，返回 `(state, project_id)`。
///
/// 断点 / 静音 / 会话编排的单测只依赖项目注册 + 磁盘路径。
#[must_use]
pub fn plain_project_state(tmp: &tempfile::TempDir) -> (AppStateWrapper, String) {
    with_placeholder_project(isolated_state(tmp), tmp)
}

/// 同 [`plain_project_state`]，但关闭 OS 文件事件源（理由见
/// [`isolated_state_without_os_watch`]）。
///
/// 夹具名把差异写在名字里：拿到它就用它断言（不要指望内核投递会驱动任何东西）。
#[must_use]
pub fn plain_project_state_without_os_watch(tmp: &tempfile::TempDir) -> (AppStateWrapper, String) {
    with_placeholder_project(isolated_state_without_os_watch(tmp), tmp)
}

/// 在 `tempdir/proj` 上注册一个项目（两种 state 夹具共用的后半段）。
fn with_placeholder_project(
    state: AppStateWrapper,
    tmp: &tempfile::TempDir,
) -> (AppStateWrapper, String) {
    let project_dir = tmp.path().join("proj");
    std::fs::create_dir_all(&project_dir).expect("fixture: project dir");
    let project = state
        .project_manager
        .lock()
        .expect("fixture: project_manager")
        .add_project(project_dir, None, None, None)
        .expect("fixture: add_project");
    (state, project.id)
}

/// 初始化一个带**首个提交**的真实 git 仓（测试夹具）。
///
/// 路径由调用方从 `tempfile::TempDir` 派生（红线 13）；断言只打 git 归一化视图（红线 11）。
/// 收在这里是因为「建一个可用仓库」在多个域的单测里重复（git status 编排 / watcher 生命周期）。
pub fn init_git_repo(dir: &std::path::Path) {
    let repo = git2::Repository::init(dir).expect("fixture: init git repo");
    let sig = git2::Signature::now("Test", "test@test.com").expect("fixture: signature");
    std::fs::write(dir.join("README.md"), "# Test\n").expect("fixture: write README");
    let mut index = repo.index().expect("fixture: index");
    index
        .add_path(std::path::Path::new("README.md"))
        .expect("fixture: add README");
    index.write().expect("fixture: write index");
    let tree = repo
        .find_tree(index.write_tree().expect("fixture: write tree"))
        .expect("fixture: find tree");
    repo.commit(Some("HEAD"), &sig, &sig, "init", &tree, &[])
        .expect("fixture: initial commit");
}

/// 夹具专用 `git`：**密闭的配置环境**（不读本机的 system / global 配置）+ 统一执行接口。
///
/// # 为什么配置也要隔离
///
/// 测试仓的形态必须只由夹具决定，不能被「跑测试的那台机器」的 git 配置改写。两类实测
/// 事故都出在这里：
///
/// - `init.defaultBranch` —— v1.0.15 的 CI：macOS 的系统 gitconfig 写着 `main`、CI 上是
///   `master`，同一个夹具于是本地绿、CI 红（`git push origin main` ⇒ src refspec 不存在）；
/// - `core.autocrlf` —— 红线 11 的由来（Windows 安装器的 system 配置默认 `true`）。
///
/// `tempdir()` 隔离文件系统，本模块隔离配置，同一套「夹具不依赖环境」的原则。
///
/// 只关**配置来源**，不动其它 `GIT_*` 语义：仓库自己的 `.git/config` 仍然生效 ——
/// 夹具正是靠它钉 `user.*` / `core.autocrlf`。
///
/// 一律经 `core::exec` facade（红线 1），**不**直接 spawn —— 密闭环境与执行入口各只有一处。
fn hermetic_git_env() -> Vec<(&'static str, String)> {
    vec![
        ("GIT_CONFIG_NOSYSTEM", "1".to_string()),
        (
            "GIT_CONFIG_GLOBAL",
            hermetic_gitconfig_path().to_string_lossy().into_owned(),
        ),
        ("GIT_ATTR_NOSYSTEM", "1".to_string()),
        ("GIT_TERMINAL_PROMPT", "0".to_string()),
    ]
}

/// 走 `core::exec`（生产执行 facade）的夹具 git 命令 —— 密闭配置环境。
///
/// 返回原始 `ExecOutput`，**不**断言退出码：夹具常用「预期失败」的命令（merge 冲突、
/// `config --get` 取不到值）。需要断言成功时用 [`git_fixture`]。
pub async fn exec_git_fixture(
    dir: &std::path::Path,
    args: &[&str],
) -> crate::common::executor::ExecOutput {
    let dir = dir.to_string_lossy().into_owned();
    let env = hermetic_git_env();
    let env_refs: Vec<(&str, &str)> = env.iter().map(|(k, v)| (*k, v.as_str())).collect();
    crate::core::exec::collect_with(
        &crate::common::executor::factory::ExecTarget::Local,
        crate::common::executor::SpawnOptions::new("git", args)
            .with_current_dir(&dir)
            .with_env(&env_refs),
    )
    .await
    .expect("fixture: spawn git")
}

/// [`exec_git_fixture`] 的同步形态（`#[test]` 里用；`SpawnOptions` 同一份定义）。
pub fn exec_git_fixture_blocking(
    dir: &std::path::Path,
    args: &[&str],
) -> crate::common::executor::ExecOutput {
    let dir = dir.to_string_lossy().into_owned();
    let env = hermetic_git_env();
    let env_refs: Vec<(&str, &str)> = env.iter().map(|(k, v)| (*k, v.as_str())).collect();
    crate::core::exec::collect_blocking_with(
        &crate::common::executor::factory::ExecTarget::Local,
        crate::common::executor::SpawnOptions::new("git", args)
            .with_current_dir(&dir)
            .with_env(&env_refs),
    )
    .expect("fixture: spawn git")
}

/// 一个**不存在**的 global config 路径：git 把缺失的文件当成空配置。
///
/// 不能写 `/dev/null`（Windows 没有这个路径），也不能指向 `$HOME/.gitconfig` —— 那正是要
/// 隔离的东西。目录用 `TempDir` 持有到进程结束，保证路径既不存在、也不会被并发测试撞上。
fn hermetic_gitconfig_path() -> std::path::PathBuf {
    static DIR: std::sync::OnceLock<tempfile::TempDir> = std::sync::OnceLock::new();
    DIR.get_or_init(|| tempfile::tempdir().expect("fixture: hermetic git config dir"))
        .path()
        .join("gitconfig")
}

/// 在 `dir` 里跑 git（夹具专用），断言成功并返回**原始** stdout（`-z` 输出按 NUL 保留）。
///
/// 生产路径一律走 transport（红线 1）；本函数只用于夹具建仓 / 造状态。
#[must_use]
pub fn git_fixture(dir: &std::path::Path, args: &[&str]) -> Vec<u8> {
    let out = exec_git_fixture_blocking(dir, args);
    assert!(
        out.exit_code == 0,
        "git {args:?} failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    out.stdout
}

/// 让脚本文件具备可执行位（Unix 语义）；无腿平台给空 stub，调用点保持无条件。
///
/// 收在这里的理由与本文档头一致：同一段 9 行 chmod 原先在 `core/exec.rs`、`core/exec_env.rs`、
/// `common/utils/command/local.rs`（×2）各写一份（4 份 ⇒ 越过「重复 ≥3 必须抽象」的线）。
/// 平台差异按门控粒度纪律落在 **item 级**（`#[cfg]` 挂在函数上，而不是测试体内的裸块，
/// 见红线 10 与 `check_platform_cfg_placement`）。
#[cfg(unix)]
pub fn make_executable(path: &std::path::Path) {
    use std::os::unix::fs::PermissionsExt;
    let mut perm = std::fs::metadata(path)
        .expect("fixture: metadata")
        .permissions();
    perm.set_mode(0o755);
    std::fs::set_permissions(path, perm).expect("fixture: chmod");
}

/// Windows stub：无 POSIX 可执行位概念（保持调用点无条件）。
#[cfg(not(unix))]
pub fn make_executable(_path: &std::path::Path) {}

/// 建一个**目录**符号链接（两平台各有真实实现：unix `symlink` / windows `symlink_dir`）。
///
/// 收在这里的理由同 [`make_executable`]：同一段两平台各一行的夹具原先在
/// `common/git/{checkout_path,path_guard,workspace_ref}.rs` 各写一份（3 份 ⇒ 越过 DRY 线）。
/// 平台差异只允许出现在 **item 级**门控上（红线 10；`check_platform_cfg_placement`）。
#[cfg(unix)]
pub fn symlink_dir(real: &std::path::Path, link: &std::path::Path) {
    std::os::unix::fs::symlink(real, link).unwrap();
}

/// Windows 实现：`symlink_dir`（与 unix 的 `symlink` 语义对齐为目录链接）。
#[cfg(windows)]
pub fn symlink_dir(real: &std::path::Path, link: &std::path::Path) {
    std::os::windows::fs::symlink_dir(real, link).unwrap();
}

/// 平台绝对路径夹具：由 `tempdir()` 推导，**目录活着**，调用方持有它。
///
/// 红线 13 的正解不是「记住别写 `/tmp/...`」，而是**让安全写法更便宜**：想要一个
/// 「平台绝对、不必存在」的路径时，一行 [`abs_fixture`] 就够，没有理由去写 POSIX 字面量。
///
/// 为什么返回 `TempDir` 而不是 `PathBuf`：只拿 `.path()` 的字符串、随即 drop，路径在断言
/// 期间就不存在了 —— `canonicalize` / 存在性判定会在 Windows 与 macOS 上给出不同答案。
///
/// ```ignore
/// let (_tmp, expected) = abs_fixture("db-dev");
/// let padded = format!("  {}  ", expected.display());
/// assert_eq!(resolve_db_dir(Some(&padded), fallback), expected);
/// ```
#[must_use]
pub fn abs_fixture(label: &str) -> (tempfile::TempDir, std::path::PathBuf) {
    let dir = tempfile::tempdir().expect("fixture: tempdir");
    let path = dir.path().join(label);
    (dir, path)
}

/// 剥掉**行注释**（`//` 及其后内容），**保留行数**（不把多行并成一行，行号仍对得上）。
///
/// # `:` 后紧跟的 `//` 不是注释
///
/// 上报模板里有 `http://127.0.0.1`：若「见到 `//` 就截断」，loopback 那一行会被整段删掉，
/// 而断言是对着半份文件说的。JS/TS 里 `//` 出现在字符串中的现实形态只有 URL，
/// 它的前一个字符必是 scheme 分隔符 `:` —— 这条规则就够，且窄到不会误伤别的形态。
///
/// # 什么时候需要它
///
/// 「某段代码里出现了 X」这类源码级判据：`contains` 对**被注释掉的**代码同样成立，
/// 于是判据只能在「代码还在」时变绿 —— 而「还在但被注释」正是它要挡的东西。
#[must_use]
pub fn strip_line_comments(body: &str) -> String {
    let mut out = String::with_capacity(body.len());
    for (index, line) in body.split('\n').enumerate() {
        if index > 0 {
            out.push('\n');
        }
        out.push_str(&line[..comment_start(line).unwrap_or(line.len())]);
    }
    out
}

/// 行内注释的起始字节位置（`//` 且前一字符不是 `:`）；无注释返回 `None`。
fn comment_start(line: &str) -> Option<usize> {
    let bytes = line.as_bytes();
    let mut i = 0;
    while i + 1 < bytes.len() {
        if bytes[i] == b'/' && bytes[i + 1] == b'/' && (i == 0 || bytes[i - 1] != b':') {
            return Some(i);
        }
        i += 1;
    }
    None
}

/// 从 `source[open]`（一个 `{` / `(` / `[`）起按括号计数，返回**块内正文**（不含两侧括号）。
///
/// # 为什么需要它
///
/// 「某段代码里出现了这个调用」必须先把范围收窄到一个块：对整份文件用 `contains`，
/// 别处的同名调用会顶替**缺失的那一处**，判据于是永远是绿的。
///
/// 只数同类括号、不认字符串字面量里的括号 —— 当前用法（闭包体 / 实参表 / 对象字面量）
/// 都不含；真含了会先 panic（找不到匹配闭括号）而不是悄悄给出错误的区段。
///
/// # Panics
///
/// `open` 越界、开头不是三种括号之一、或括号不配对。
#[must_use]
pub fn enclosed_body(source: &str, open: usize) -> &str {
    let opener = source[open..]
        .chars()
        .next()
        .unwrap_or_else(|| panic!("enclosed_body: {open} 越过源码末尾"));
    let closer = match opener {
        '{' => '}',
        '(' => ')',
        '[' => ']',
        other => panic!("enclosed_body: 只接受 `{{` / `(` / `[`，收到 {other:?}"),
    };
    let mut depth = 0usize;
    for (offset, ch) in source[open..].char_indices() {
        if ch == opener {
            depth += 1;
        } else if ch == closer {
            depth -= 1;
            if depth == 0 {
                return &source[open + 1..open + offset];
            }
        }
    }
    panic!("enclosed_body: `{opener}` 没有匹配的 `{closer}`（源码被截断？）");
}

/// 「强制走 shell 分支」的 Local transport（`open_repo_async` 恒 `None`）。
///
/// # 为什么收在这里（第 2 份 ⇒ 提前收，不等第 3 份）
///
/// 同一段「走真实 git 进程、但假装没有 git2」的 impl 原先在
/// `common/git/conflict/tests.rs` 里私有实现。`common/git/operations/info/tests.rs`
/// 的对拍（Local git2 路径 vs 脚本路径）需要一模一样的替身 —— 复制第二份就是
/// 「同一契约两个实现」的开始：任一侧补了新 trait 方法，另一侧会编译不过或行为漂移。
///
/// 它断言的是**取数路径**（git2 vs shell），与冲突域无关，故不属于 conflict 模块。
pub struct ShellLocalTransport;

#[async_trait::async_trait]
impl crate::common::git::transport::GitTransport for ShellLocalTransport {
    async fn run_git(&self, args: &[&str], work_dir: &str) -> anyhow::Result<String> {
        crate::common::executor::factory::ExecTarget::Local
            .run_git(args, work_dir)
            .await
    }

    async fn run_git_opts(
        &self,
        args: &[&str],
        work_dir: &str,
        opts: crate::common::git::transport::GitExecOptions<'_>,
    ) -> anyhow::Result<String> {
        crate::common::executor::factory::ExecTarget::Local
            .run_git_opts(args, work_dir, opts)
            .await
    }

    async fn run_git_with_stdin(
        &self,
        args: &[&str],
        work_dir: &str,
        opts: crate::common::git::transport::GitExecOptions<'_>,
        stdin: &[u8],
    ) -> anyhow::Result<String> {
        crate::common::executor::factory::ExecTarget::Local
            .run_git_with_stdin(args, work_dir, opts, stdin)
            .await
    }

    fn open_repo(&self, _path: &str) -> Option<git2::Repository> {
        None
    }

    async fn open_repo_async(&self, _path: &str) -> Option<git2::Repository> {
        None
    }

    fn exec_target(&self) -> crate::common::executor::factory::ExecTarget {
        crate::common::executor::factory::ExecTarget::Local
    }

    async fn is_git_repo(&self, _path: &str) -> bool {
        true
    }

    /// 脚本形态转交 Local 的真实实现（`RepoLayout` 的远端路径靠它取数）。
    async fn run_git_script(&self, script: &str, work_dir: &str) -> anyhow::Result<String> {
        crate::common::executor::factory::ExecTarget::Local
            .run_git_script(script, work_dir)
            .await
    }
}

/// 同步有界等待：`probe` 返回 `Some` 即返回该值，超时返回 `None`。
///
/// 用 `yield_now` 轮询而不是 `sleep`：等待的是被测逻辑落地，不是墙钟流逝。
pub fn wait_for<T>(mut probe: impl FnMut() -> Option<T>, timeout: Duration) -> Option<T> {
    let deadline = Instant::now() + timeout;
    loop {
        if let Some(value) = probe() {
            return Some(value);
        }
        if Instant::now() >= deadline {
            return None;
        }
        std::thread::yield_now();
    }
}

/// 同步有界谓词等待：成立返回 `true`，超时返回 `false`。
pub fn wait_until(mut predicate: impl FnMut() -> bool, timeout: Duration) -> bool {
    wait_for(|| predicate().then_some(()), timeout).is_some()
}

/// 异步有界谓词等待：成立返回 `true`，超时返回 `false`。
pub async fn wait_until_async(predicate: impl Fn() -> bool, timeout: Duration) -> bool {
    let deadline = tokio::time::Instant::now() + timeout;
    loop {
        if predicate() {
            return true;
        }
        if tokio::time::Instant::now() >= deadline {
            return false;
        }
        tokio::task::yield_now().await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 夹具必须**看不到**本机的 git 配置 —— 这是「夹具形态只由夹具决定」的唯一证明。
    ///
    /// macOS 的 Xcode 命令行工具在系统 gitconfig 里写着 `init.defaultBranch=main`：只要
    /// 密闭环境漏掉一个配置来源，本用例就会红。v1.0.15 的 CI 事故正是这个来源漏了 ——
    /// 同一份夹具在 macOS 上建出 `main`、在 CI 上建出 `master`，于是「push main」本地绿、CI 红。
    #[test]
    fn git_fixture_does_not_see_ambient_config() {
        let tmp = tempfile::tempdir().expect("fixture: tempdir");
        let out = exec_git_fixture_blocking(tmp.path(), &["config", "--get", "init.defaultBranch"]);
        assert!(
            out.exit_code != 0,
            "夹具读到了机器的 init.defaultBranch={:?}（密闭环境失效）",
            String::from_utf8_lossy(&out.stdout).trim()
        );
    }
}
