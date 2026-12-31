//! 服务器写回观测：等服务器安静后 diff 并记录可见噪音（只读）。

use std::sync::Arc;

/// 把一次写回报告记入证据宿主（只观测，不改写用户仓库）。
///
/// 归 `server-internal` 域：这是服务器干的事，不是客户端结论 —— 不该与「服务器
/// 起不来」争顶层注意力，但必须可查（View Logs）。
///
/// 清单条数**有界**（红线 4 / 16）：只展示前 [`METADATA_LIST_MAX`] 条并标注被省略
/// 条数 —— 稀缺只影响展示，不得让「存在写回」这个事实变得不可观测。
///
/// 只接 `&AttemptDiagnostics` + `&ExecTarget`，不接 manager：本函数是纯观测输出，
/// 依赖越窄越容易复用（红线：低耦合）。
fn report_metadata_writes(
    diag: &crate::lsp::attempt_diagnostics::AttemptDiagnostics,
    root: &std::path::Path,
    report: &crate::lsp::project_metadata::MetadataWriteReport,
    git_target: &crate::common::executor::factory::ExecTarget,
) {
    diag.push_line_from(
        crate::lsp::types::LogSource::ServerInternal,
        "warn",
        &report.summary(),
    );
    for path in report
        .added
        .iter()
        .chain(report.modified.iter())
        .take(METADATA_LIST_MAX)
    {
        diag.push_line_from(
            crate::lsp::types::LogSource::ServerInternal,
            "info",
            &format!("  metadata: {path}"),
        );
    }
    if report.total() > METADATA_LIST_MAX {
        diag.push_line_from(
            crate::lsp::types::LogSource::ServerInternal,
            "info",
            &format!(
                "  metadata: … and {} more (see git status for the full set)",
                report.total() - METADATA_LIST_MAX
            ),
        );
    }

    // AC3：**是否受 git 跟踪由 git 回答**，本模块不自造 `.gitignore` 解析
    //（那会是影子副本 —— 红线 17 的反向）。抽样一条即可回答「有没有可见噪音」。
    if let Some(visible) = first_visible_noise(root, report, git_target) {
        diag.push_line_from(
            crate::lsp::types::LogSource::ServerInternal,
            "warn",
            &format!(
                "  {} of these are untracked and not ignored — they will show up in the \
                 Git panel. Add a .gitignore rule if that is unwanted (Neeko will not \
                 modify your repository).",
                visible
            ),
        );
    }
}

/// 等服务器「安静下来」后观测一次写回（幂等），跑在阻塞池上。
///
/// ## 为什么不是握手后立刻 diff（第一性原理）
///
/// 要观测的事实是「服务器在**它的启动过程**里写了什么」。写入时刻由服务器的调度
/// 决定，不由握手决定：jdtls 的 Maven 导入是 `initialize` 响应之后才
/// `Job.schedule()` 的异步 job —— 实测 `.classpath` mtime 比握手完成晚约 5 秒。
/// 在握手后 diff 必然空手而归（历史缺陷：功能对目标服务器恒为空）。
///
/// 正确的信号是「服务器安静下来」：在途 `$/progress` 清空 = 导入/索引结束。
///
/// **只接四个窄参数**（证据句柄 / 观测器 / 执行环境 / 进度集合），不接 manager：
/// 后台任务与编排对象之间没有反向依赖。
pub(super) fn schedule_metadata_observation(
    diag: Arc<crate::lsp::attempt_diagnostics::AttemptDiagnostics>,
    watch: Arc<crate::lsp::project_metadata::MetadataWatch>,
    target: crate::common::executor::factory::ExecTarget,
    in_flight: Arc<std::sync::Mutex<std::collections::HashSet<String>>>,
) {
    // 轮询而非事件：进度事件在 reader 线程上处理，把 fs + `git` 子进程塞进那条
    // 线程会拖慢全部报文（红线 3）。这里跑在阻塞池，周期与总时长都有界。
    let spawned = std::thread::Builder::new()
        .name("lsp-metadata-watch".to_string())
        .spawn(move || {
            let deadline = std::time::Instant::now() + METADATA_SETTLE_TIMEOUT;
            while std::time::Instant::now() < deadline {
                let idle = in_flight.lock().map(|set| set.is_empty()).unwrap_or(true);
                if idle {
                    break;
                }
                std::thread::sleep(METADATA_SETTLE_POLL);
            }
            if let Some(report) = watch.observe() {
                report_metadata_writes(&diag, watch.root(), &report, &target);
            }
        });
    if let Err(e) = spawned {
        // 起不了线程不是会话故障：写回观测是**可选证据**，丢了不影响编辑。
        log::warn!("[LSP] failed to spawn metadata observation thread: {e}");
    }
}

/// 抽样判定写回文件在 git 眼中是否可见（返回首个命中的路径）。
///
/// 只用一次 `git status --porcelain -z -- <paths>`：与 Git 面板同一事实源。
/// 任何失败（非仓库 / git 不可用）都回 `None` —— 不知道不得拿猜测填空。
fn first_visible_noise(
    workspace_root: &std::path::Path,
    report: &crate::lsp::project_metadata::MetadataWriteReport,
    target: &crate::common::executor::factory::ExecTarget,
) -> Option<usize> {
    let paths: Vec<&str> = report
        .added
        .iter()
        .chain(report.modified.iter())
        .take(METADATA_LIST_MAX)
        .map(String::as_str)
        .collect();
    if paths.is_empty() {
        return None;
    }
    let root = workspace_root.to_str()?;
    let mut args: Vec<&str> = vec!["status", "--porcelain", "-z", "--"];
    args.extend(paths.iter().copied());
    // **按项目环境分发**（红线 1）：`target` 由调用方从会话上下文传入，本函数不假定
    // 自己跑在宿主上。已跑在阻塞池上（唯一调用点），故用同步桥（红线 3 的允许位置）。
    let run = crate::core::exec::collect_blocking_with(
        target,
        crate::common::executor::SpawnOptions::new("git", &args).with_current_dir(root),
    )
    .ok()?;
    if run.exit_code != 0 {
        return None;
    }
    let stdout = String::from_utf8_lossy(&run.stdout);
    let visible = paths
        .iter()
        .filter(|p| {
            crate::lsp::project_metadata::classify_git_tracking(&stdout, p).is_visible_noise()
        })
        .count();
    (visible > 0).then_some(visible)
}

/// 写回清单的展示上限（不是观测上限 —— 总数始终在摘要里）。
const METADATA_LIST_MAX: usize = 20;

/// 等服务器「安静下来」的最长时间：超过它仍观测一次（宁可早一点报，不要永不报）。
///
/// 取值依据：jdtls 在本次事故仓库的 Maven 导入实测 ~6s；给 60s 覆盖大型多模块工程，
/// 又不至于让后台线程长期驻留。
const METADATA_SETTLE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(60);

/// 静默判定的轮询周期（一次会话一条线程，250ms 的 `HashSet::is_empty` 成本可忽略）。
const METADATA_SETTLE_POLL: std::time::Duration = std::time::Duration::from_millis(250);
