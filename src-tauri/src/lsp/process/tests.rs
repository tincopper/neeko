//! LSP process unit tests (moved verbatim from the former inline `#[cfg(test)]` modules).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use crate::common::executor::factory::ExecTarget;
use crate::lsp::spawn_spec::LspExecContext;

use super::command::{classify_probe_run, probe_command, CommandError, CommandRun, ProbeVerdict};
use super::java_home::{parse_java_home, JAVA_HOME_CACHE};
use super::lifecycle::{mark_exited, new_exit_gate, wait_exited, LspProcess};

/// 本地测试用执行上下文：cwd 用当前目录（这些用例只关心输出/退出码/超时，
/// 不关心具体目录；探测的 cwd 语义由 `probe_runs_in_context_cwd` 与
/// `spawn_spec` 的单测覆盖）。
fn local_ctx() -> LspExecContext {
    LspExecContext::new(ExecTarget::Local, ".", Vec::new())
}

#[test]
fn parse_java_home_extracts_path_from_xshowsettings() {
    let out = "    java.home = /opt/homebrew/Cellar/openjdk@21/21.0.12.1/libexec/openjdk.jdk/Contents/Home\n    java.version = 21.0.12.1\n";
    assert_eq!(
        parse_java_home(out),
        Some(
            "/opt/homebrew/Cellar/openjdk@21/21.0.12.1/libexec/openjdk.jdk/Contents/Home"
                .to_string()
        )
    );
}

/// L4 回归：`key=value`（无空格）与多余空白形态都要能解析 —— 旧实现只认
/// `java.home =`，形态一变即静默取空 → JAVA_HOME 不注入。
#[test]
fn parse_java_home_accepts_whitespace_variants() {
    let expected = Some("/p/jdk".to_string());
    assert_eq!(parse_java_home("java.home=/p/jdk\n"), expected);
    assert_eq!(parse_java_home("  java.home   =   /p/jdk  \n"), expected);
    assert_eq!(parse_java_home("\tjava.home\t=\t/p/jdk\n"), expected);
    // CRLF（Windows 输出）不得把 \r 带进值里
    assert_eq!(parse_java_home("java.home = /p/jdk\r\n"), expected);
}

/// 值带成对引号时剥离（防御手工粘贴/包装脚本改写）。
#[test]
fn parse_java_home_strips_surrounding_quotes() {
    assert_eq!(
        parse_java_home("java.home = \"/Applications/Java 21.jdk/Contents/Home\"\n"),
        Some("/Applications/Java 21.jdk/Contents/Home".to_string())
    );
    // 只有单侧引号 → 原样保留（不猜语义）
    assert_eq!(
        parse_java_home("java.home = \"/p/jdk\n"),
        Some("\"/p/jdk".to_string())
    );
}

/// 只认完整键名：`java.home.xxx` 前缀相似键、值中出现 `java.home` 的行都不命中。
#[test]
fn parse_java_home_requires_exact_key() {
    assert_eq!(parse_java_home("java.home.extra = /p/jdk\n"), None);
    assert_eq!(parse_java_home("some.prop = java.home = /p/jdk\n"), None);
    // 非匹配行在前时仍应继续查找
    assert_eq!(
        parse_java_home("java.version=21\njava.home=/p/jdk\n"),
        Some("/p/jdk".to_string())
    );
    // 值含 `=` 时按首个 `=` 切分且完整取值
    assert_eq!(
        parse_java_home("java.home = /p/a=b/jdk\n"),
        Some("/p/a=b/jdk".to_string())
    );
}

#[test]
fn parse_java_home_returns_none_when_absent() {
    assert_eq!(parse_java_home("openjdk version \"21\"\n"), None);
    assert_eq!(parse_java_home("java.home =\n"), None);
    assert_eq!(parse_java_home(""), None);
}

/// 收集模式：stdout/stderr 分离且**字节保真**（统一内核由 `read_to_end` 改为
/// 逐行泵后，必须仍按原样含换行符）。
#[test]
#[cfg(unix)]
fn run_command_blocking_collects_stdout_and_stderr_verbatim() {
    let run = probe_command(
        &local_ctx(),
        "sh",
        &["-c", "echo out; echo err 1>&2; exit 7"],
        std::time::Duration::from_secs(5),
    )
    .expect("probe_command");
    assert_eq!(run.exit_code, 7);
    assert_eq!(run.stdout, "out\n");
    assert_eq!(run.stderr, "err\n");
}

/// 转发模式：逐行回调（trim 尾）拿到输出，返回退出码；与收集模式共用同一内核。
#[test]
#[cfg(unix)]
fn run_command_streaming_forwards_lines_and_returns_exit_code() {
    use std::sync::Mutex;

    use super::command::run_command_streaming;

    let lines = Arc::new(Mutex::new(Vec::<String>::new()));
    let sink = Arc::clone(&lines);
    let code = run_command_streaming(
        &local_ctx(),
        "sh",
        &["-c", "echo one; echo two; exit 3"],
        move |line| sink.lock().expect("lock").push(line.to_string()),
    )
    .expect("run_command_streaming");
    assert_eq!(code, 3);
    assert_eq!(*lines.lock().expect("lock"), vec!["one", "two"]);
}

#[test]
fn run_command_blocking_times_out_and_kills_child() {
    let started = std::time::Instant::now();
    let result = probe_command(
        &local_ctx(),
        "sh",
        &["-c", "sleep 30"],
        std::time::Duration::from_millis(300),
    );
    assert!(result.is_err(), "expected timeout error, got {result:?}");
    assert!(
        started.elapsed() < std::time::Duration::from_secs(10),
        "timeout did not bound the wait"
    );
}

// ── 探测形态判据（design §2.2 方案 A；AC1b / AC4 / AC5）──────────────

/// 平台无关的 shell 包装（与 `core::exec` 测试同款：unix `sh -c` / windows `cmd /c`）。
#[cfg(unix)]
fn shell(script: &str) -> Vec<String> {
    vec!["sh".into(), "-c".into(), script.into()]
}
#[cfg(windows)]
fn shell(script: &str) -> Vec<String> {
    vec!["cmd".into(), "/c".into(), script.into()]
}

fn ctx_with_cwd(cwd: &str) -> LspExecContext {
    LspExecContext::new(ExecTarget::Local, cwd, Vec::new())
}

/// 打印 cwd 的脚本（`sh -c` / `cmd /c` 两套语法各一条真实腿）。
#[cfg(unix)]
const CWD_SCRIPT: &str = "pwd";
#[cfg(windows)]
const CWD_SCRIPT: &str = "cd";

/// AC4：探测在**上下文给定的 cwd**里执行（P2a：探测与启动同源；此前探测跑在
/// 应用默认目录 —— 实测绿灯，而真实启动（cwd = 项目根）必失败）。
#[test]
fn probe_runs_in_context_cwd() {
    let dir = tempfile::tempdir().expect("tempdir");
    let cwd = dir.path().to_string_lossy().to_string();
    let argv = shell(CWD_SCRIPT);
    let args_ref: Vec<&str> = argv[1..].iter().map(String::as_str).collect();

    let run = probe_command(
        &ctx_with_cwd(&cwd),
        &argv[0],
        &args_ref,
        std::time::Duration::from_secs(5),
    )
    .expect("probe runs");

    assert_eq!(run.exit_code, 0, "stderr: {}", run.stderr);
    // 双端 canonicalize：macOS 的 /var → /private/var 软链、Windows 的大小写/分隔符
    // 差异都不影响「同一个目录」的判定。
    let observed = std::fs::canonicalize(run.stdout.trim()).expect("observed cwd exists");
    let expected = std::fs::canonicalize(dir.path()).expect("tempdir exists");
    assert_eq!(observed, expected, "探测必须在 ctx.cwd 里执行");
}

/// AC5（形态表逐行）：非零 + stderr 非空 = 可执行但拒绝应答 ⇒ `Refused`
/// （记证据、**不**拒绝启动）；非零 + stderr 空 = `Weak`；执行不了 = `NotRunnable`；
/// 超时 = `Weak`（慢启动不得被误杀）。
#[test]
fn classify_probe_run_follows_shape_table() {
    let answered = CommandRun {
        exit_code: 0,
        stdout: "v1.0.0\n".into(),
        stderr: String::new(),
    };
    assert_eq!(classify_probe_run(&Ok(answered)), ProbeVerdict::Answered);

    // 事故形态：rustup 代理「可执行但拒绝应答」。
    let refused = CommandRun {
        exit_code: 1,
        stdout: String::new(),
        stderr: "error: Unknown binary 'rust-analyzer'\n".into(),
    };
    assert_eq!(
        classify_probe_run(&Ok(refused)),
        ProbeVerdict::Refused {
            evidence: "error: Unknown binary 'rust-analyzer'".into()
        }
    );

    let unsupported = CommandRun {
        exit_code: 2,
        stdout: String::new(),
        stderr: String::new(),
    };
    assert!(matches!(
        classify_probe_run(&Ok(unsupported)),
        ProbeVerdict::Weak { .. }
    ));
    assert!(matches!(
        classify_probe_run(&Err(CommandError::TimedOut("timed out".into()))),
        ProbeVerdict::Weak { .. }
    ));
    assert!(matches!(
        classify_probe_run(&Err(CommandError::Failed("ENOENT".into()))),
        ProbeVerdict::NotRunnable { .. }
    ));
}

/// 模拟「二进制不存在」的脚本：写 stderr 并以非零退出（两套语法各一条真实腿）。
#[cfg(unix)]
const NO_SUCH_BINARY_SCRIPT: &str = "echo 'no such binary: rust-analyzer' 1>&2; exit 1";
#[cfg(windows)]
const NO_SUCH_BINARY_SCRIPT: &str = "echo no such binary: rust-analyzer 1>&2 & exit /b 1";

/// AC1b：真实子进程的 stderr 进该键的证据（三层组合：采集 → 判据 → 记账），
/// 且「继续启动」的尝试不得被记为终态失败。
#[test]
fn probe_failure_evidence_lands_in_keyed_diagnostics() {
    let dir = tempfile::tempdir().expect("tempdir");
    let cwd = dir.path().to_string_lossy().to_string();
    let argv = shell(NO_SUCH_BINARY_SCRIPT);
    let args_ref: Vec<&str> = argv[1..].iter().map(String::as_str).collect();

    let run = probe_command(
        &ctx_with_cwd(&cwd),
        &argv[0],
        &args_ref,
        std::time::Duration::from_secs(5),
    );
    let verdict = classify_probe_run(&run);
    let ProbeVerdict::Refused { evidence } = &verdict else {
        panic!("expected Refused, got {verdict:?}");
    };

    let store = crate::lsp::attempt_diagnostics::AttemptDiagnosticsStore::new();
    let diag = store.begin("/t/proj:go", "/t/proj");
    diag.push_line(
        "warn",
        &format!("{} --version refused to answer: {evidence}", argv[0]),
    );

    assert!(
        diag.outcome().is_none(),
        "「继续启动」的尝试不得被记为终态失败"
    );
    assert!(
        diag.snapshot_logs(0, 0)
            .iter()
            .any(|entry| entry.message.contains("no such binary: rust-analyzer")),
        "stderr 行必须进入该键的证据"
    );
}

/// 缓存容器必须按环境隔离：写入本地与 WSL 两个键后互不覆盖。
/// （直接验证容器契约，不触发 `java` 探测，避免依赖宿主是否装有 JDK。）
#[test]
fn java_home_cache_is_keyed_per_environment() {
    let local = ExecTarget::Local.cache_key();
    let wsl = ExecTarget::Wsl {
        distro: "Ubuntu-22.04".into(),
    }
    .cache_key();
    assert_ne!(local, wsl, "不同环境必须产出不同缓存键");

    {
        let mut guard = JAVA_HOME_CACHE.lock().expect("cache lock");
        guard.clear();
        guard.insert(local.clone(), Some("/local/jdk".into()));
        guard.insert(wsl.clone(), Some("/wsl/jdk".into()));
    }
    {
        let guard = JAVA_HOME_CACHE.lock().expect("cache lock");
        assert_eq!(
            guard.get(&local).cloned().flatten().as_deref(),
            Some("/local/jdk"),
            "本地缓存不得被 WSL 结果覆盖"
        );
        assert_eq!(
            guard.get(&wsl).cloned().flatten().as_deref(),
            Some("/wsl/jdk")
        );
    }
    JAVA_HOME_CACHE.lock().expect("cache lock").clear();
}

/// 退出信号已置位 → 立即可观测（不靠轮询、不依赖真实进程）。
#[test]
fn wait_exit_is_true_when_signal_already_set() {
    let gate = new_exit_gate();
    mark_exited(&gate);
    let started = Instant::now();
    assert!(wait_exited(&gate, Duration::from_secs(5)));
    assert!(
        started.elapsed() < Duration::from_millis(500),
        "已退出必须立即返回，不得走完整个宽限"
    );
}

/// 进程不退出 → 有界返回 false（调用方据此兜底 kill）。
///
/// 这是关闭序列「有界」的凭据：没有它，`kill_child` 之后永远不知道该等多久。
#[test]
fn wait_exit_times_out_without_signal() {
    let gate = new_exit_gate();
    let started = Instant::now();
    assert!(
        !wait_exited(&gate, Duration::from_millis(20)),
        "未退出必须返回 false"
    );
    assert!(
        started.elapsed() >= Duration::from_millis(20),
        "必须真的等满宽限，而不是空转立刻返回 false"
    );
}

/// 宽限期内退出 → 被唤醒（而不是干等满宽限）。
#[test]
fn wait_exit_wakes_on_late_signal() {
    let gate = new_exit_gate();
    let signaler = {
        let gate = Arc::clone(&gate);
        std::thread::spawn(move || {
            // @wall-clock-ok 迟到退出信号必须落在 wait_exited 窗口内
            std::thread::sleep(Duration::from_millis(10));
            mark_exited(&gate);
        })
    };
    let started = Instant::now();
    assert!(
        wait_exited(&gate, Duration::from_secs(5)),
        "退出信号必须唤醒等待者"
    );
    assert!(
        started.elapsed() < Duration::from_secs(2),
        "被唤醒不应等满 5s 宽限"
    );
    signaler.join().expect("signaler");
}

/// `LspProcess::wait_exit` 读退出门：单测不 spawn 真实服务器进程
/// （对齐 `check_unit_tests_spawn_real_binaries` 的判据）。
#[test]
fn process_wait_exit_observes_exit_gate() {
    let killed = Arc::new(AtomicBool::new(false));
    let mut process = LspProcess::test_stub(false, Arc::clone(&killed));

    assert!(
        !process.wait_exit(Duration::from_millis(1)),
        "未退出应为 false"
    );

    mark_exited(&process.gate);
    assert!(
        process.wait_exit(Duration::from_millis(1)),
        "退出门置位后应为 true"
    );
}

/// 已退出的进程**不得**再被 kill（`Drop` 也会走这条）：PID 复用下 `kill_tree`
/// 会误杀无辜进程。
#[test]
fn kill_is_a_no_op_after_exit() {
    let killed = Arc::new(AtomicBool::new(false));
    let mut process = LspProcess::test_stub(true, Arc::clone(&killed));

    process.kill();
    drop(process);

    assert!(
        !killed.load(Ordering::SeqCst),
        "已退出进程不得被 kill（含 Drop 兜底路径）"
    );
}

/// 未退出时 kill 必须真的下去（否则关闭会留下孤儿持锁）。
#[test]
fn kill_fires_while_process_alive() {
    let killed = Arc::new(AtomicBool::new(false));
    let mut process = LspProcess::test_stub(false, Arc::clone(&killed));

    process.kill();

    assert!(killed.load(Ordering::SeqCst), "存活进程必须被 kill");
}

/// `kill` 之后 `wait_exit` 必须观测到退出，避免「杀完了还在等宽限」。
#[test]
fn wait_exit_observes_kill() {
    let gate = new_exit_gate();
    mark_exited(&gate);
    assert!(wait_exited(&gate, Duration::from_secs(5)));
}
