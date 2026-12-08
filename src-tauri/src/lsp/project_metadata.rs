//! 服务器写回项目元数据的**观测**（只读，不改写用户仓库一个字节）。
//!
//! ## 为什么需要它（2026-12-08 实测）
//!
//! 用户 Java 仓库里 `.classpath` / `.factorypath` / `.settings/*.prefs` 的 mtime 全部是
//! `2026-11-12 18:51:35`，与 jdtls data 目录创建时刻（`18:51:29`）同一秒 ——
//! **这些文件是 Neeko 启动的 jdtls 会话写的**，共 42 个 `.factorypath`。
//!
//! 该仓 `.gitignore` 只忽略 `.classpath` / `.project` / `.settings`，**没有**
//! `.factorypath` 规则，于是 Git 面板常年挂 42 条 `?? …/.factorypath`。用户看到的是
//! 「Neeko 弄脏了我的仓库」，而 Neeko 一个字节都没提示。
//!
//! ## 边界（不可越）
//!
//! - **只观测**：只读文件系统，不创建、不修改、不删除用户文件；不写 `.gitignore`。
//! - **不改 jdtls 行为**：m2e 是否写元数据是上游 + 用户工程侧的事，这里只负责让它可见。
//! - **不猜忽略规则**：某文件是否受 git 跟踪 / 是否被忽略，由 git 自己回答
//!   （`git ls-files` / `git status`），本模块**不自造** `.gitignore` 解析器 —— 那是
//!   维护对方状态的影子副本（红线 17 的反向）。
//!
//! ## 观测窗口（第一性原理）
//!
//! 要观测的事实是「服务器在**它的启动过程**里写了什么」。写入时刻不可预知：
//! jdtls 的 Maven 导入是 `initialize` 响应**之后**才调度的异步 job
//! （`InitHandler.triggerInitialization` → `Job.schedule()`），实测 `.classpath`
//! 的 mtime 比握手完成晚约 5 秒。
//!
//! 因此「握手返回就 diff」必然空手而归（历史缺陷）。正确的信号是**服务器安静下来**：
//! 在途 `$/progress` 清空即导入/索引结束。见 [`MetadataWatch`] 与
//! `LspManager::schedule_metadata_observation`。
//!
//! ## 覆盖范围为什么是「已知文件名」而不是全项目扫描
//!
//! 全项目扫描会与 watcher 域的排除规则冲突，且在大仓上代价不可控。这里只盯
//! **服务器会写的 Eclipse/JDT 元数据**（[`METADATA_NAMES`] + `.settings/` 目录），
//! 这是有界且可解释的集合。

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use crate::common::executor::factory::ExecTarget;

/// 服务器会写的 Eclipse/JDT 元数据文件名（项目根）。
///
/// 新增项 = 新增一个名字（开闭）；**不要**改成「扫描所有隐藏文件」——
/// 那会把 `.git` / `.idea` / 用户自己的点文件全卷进来。
pub(crate) const METADATA_NAMES: &[&str] = &[".classpath", ".project", ".factorypath"];

/// 服务器会写的元数据**目录**（相对项目根）。目录内文件逐个纳入。
pub(crate) const METADATA_DIRS: &[&str] = &[".settings"];

/// 单个元数据文件的观测记录。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct MetadataFileState {
    /// 相对项目根的路径（`/` 分隔，跨平台稳定 —— 与 git 输出同形）。
    pub relative_path: String,
    /// 文件字节数（改动判定用；不读内容，避免把大文件读进内存）。
    pub size: u64,
    /// 最后修改时刻（Unix 秒）。**只用于判定「有没有变」**，不作为展示时间。
    pub mtime_secs: u64,
}

/// 一次快照：相对路径 → 状态。
pub(crate) type MetadataSnapshot = BTreeMap<String, MetadataFileState>;

/// 快照与 diff 的结果。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct MetadataWriteReport {
    /// 会话期间**新增**的元数据文件（会话前不存在）。
    pub added: Vec<String>,
    /// 会话期间**修改**的元数据文件（会话前存在且 size/mtime 变化）。
    pub modified: Vec<String>,
}

impl MetadataWriteReport {
    /// 是否观测到任何写回。
    #[must_use]
    pub(crate) const fn is_empty(&self) -> bool {
        self.added.is_empty() && self.modified.is_empty()
    }

    /// 受影响文件的并集条数（用于「只提示一次」的判据与展示）。
    #[must_use]
    pub(crate) const fn total(&self) -> usize {
        self.added.len() + self.modified.len()
    }

    /// 单行摘要（进日志证据；完整清单另存）。
    #[must_use]
    pub(crate) fn summary(&self) -> String {
        format!(
            "server wrote {} project metadata file(s): {} added, {} modified",
            self.total(),
            self.added.len(),
            self.modified.len()
        )
    }
}

/// 收集项目根的元数据快照（**阻塞 I/O**：调用方必须放进 `spawn_blocking`）。
///
/// 只读：任何 IO 错误都被吞成「该项不存在」——观测失败不得影响会话启动。
#[must_use]
pub(crate) fn snapshot_metadata(root: &Path) -> MetadataSnapshot {
    let mut out = MetadataSnapshot::new();

    for name in METADATA_NAMES {
        if let Some(state) = stat_relative(root, name) {
            out.insert(state.relative_path.clone(), state);
        }
    }

    for dir in METADATA_DIRS {
        let dir_path = root.join(dir);
        let Ok(entries) = std::fs::read_dir(&dir_path) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            if !file_type.is_file() {
                continue;
            }
            let Some(file_name) = entry.file_name().to_str().map(str::to_owned) else {
                continue;
            };
            let relative = format!("{dir}/{file_name}");
            if let Some(state) = stat_relative(root, &relative) {
                out.insert(state.relative_path.clone(), state);
            }
        }
    }

    out
}

/// 单个相对路径的 stat（不存在 / 非文件 → `None`）。
fn stat_relative(root: &Path, relative: &str) -> Option<MetadataFileState> {
    let path: PathBuf = root.join(relative);
    let meta = std::fs::metadata(&path).ok()?;
    if !meta.is_file() {
        return None;
    }
    let mtime_secs = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_secs());
    Some(MetadataFileState {
        relative_path: relative.to_string(),
        size: meta.len(),
        mtime_secs,
    })
}

/// 比对两次快照：只报**新增**与**修改**，不报删除（服务器删元数据不是本任务的范围，
/// 且把删除混进来会让「写回」这个语义变模糊）。
#[must_use]
pub(crate) fn diff_metadata(
    before: &MetadataSnapshot,
    after: &MetadataSnapshot,
) -> MetadataWriteReport {
    let mut report = MetadataWriteReport::default();
    for (relative, state) in after {
        match before.get(relative) {
            None => report.added.push(relative.clone()),
            Some(prev) if prev != state => report.modified.push(relative.clone()),
            Some(_) => {}
        }
    }
    // BTreeMap 已按路径排序，但 added/modified 是分别 push 的 —— 显式排序保证稳定输出
    // （证据的顺序必须可复现，否则测试与人工核对都会漂）。
    report.added.sort();
    report.modified.sort();
    report
}

/// 快照 + diff 的便捷组合（同一调用点完成一次观测）。
#[must_use]
pub(crate) fn observe_writes(root: &Path, before: &MetadataSnapshot) -> MetadataWriteReport {
    diff_metadata(before, &snapshot_metadata(root))
}

/// 写回观测器：持有**基线快照**与**已报告指纹**，`observe` 幂等。
///
/// 为什么需要它而不是每次现拍快照：观测点有多个（握手后、静默后），基线必须是
/// **服务器启动前**那一份；否则第二次观测会把第一次已报告的文件当成「新增」。
///
/// 幂等由指纹保证：同一文件集合只报告一次，内容变化但集合不变时不再打扰。
#[derive(Debug)]
pub(crate) struct MetadataWatch {
    root: PathBuf,
    baseline: MetadataSnapshot,
    /// 已报告过的集合指纹（`None` = 还没报告过）。
    reported: std::sync::Mutex<Option<u64>>,
}

impl MetadataWatch {
    /// 建立观测器并拍基线快照。
    ///
    /// **非 Local 目标一律回 `None`**：本模块用 `std::fs` 读项目目录，而 WSL / SSH
    /// 项目的 `workspace_root` 是远端路径 —— 本地读它只会得到空快照，然后静默地
    /// 报告「没有写回」。显式不观测 + 一条日志，好过让用户以为服务器没写过东西。
    /// （红线 1：跨环境读写必须按项目环境分发；远端实现落地前不假装支持。）
    #[must_use]
    pub(crate) fn new(root: &Path, target: &ExecTarget) -> Option<Self> {
        if !matches!(target, ExecTarget::Local) {
            log::info!(
                "[LSP] metadata write observation is local-only; skipping for {}",
                root.display()
            );
            return None;
        }
        Some(Self {
            root: root.to_path_buf(),
            baseline: snapshot_metadata(root),
            reported: std::sync::Mutex::new(None),
        })
    }

    /// 观测一次：有**新的**写回集合时返回报告，否则 `None`（含「无写回」与「已报告过」）。
    #[must_use]
    pub(crate) fn observe(&self) -> Option<MetadataWriteReport> {
        let report = observe_writes(&self.root, &self.baseline);
        if report.is_empty() {
            return None;
        }
        let fingerprint = notice_fingerprint(&report);
        let mut reported = self.reported.lock().ok()?;
        if *reported == Some(fingerprint) {
            return None;
        }
        *reported = Some(fingerprint);
        Some(report)
    }

    /// 项目根（报告文案用）。
    #[must_use]
    pub(crate) fn root(&self) -> &Path {
        &self.root
    }
}

/// 写回文件在 git 眼中的处境（**由 git 回答，本模块不解析 `.gitignore`**）。
///
/// 为什么必须问 git：忽略规则的语义（嵌套 `.gitignore`、`core.excludesFile`、
/// `.git/info/exclude`、`!` 反忽略、目录规则）无法在客户端重实现而不成为影子副本
/// （红线 17 的反向）。`git status --porcelain -z -- <paths>` 的输出来自 git 自己，
/// 三种结局天然可分：
///
/// - 输出里有该路径 ⇒ **未跟踪**（会出现在 Git 面板）；
/// - 输出为空且文件存在 ⇒ **已跟踪且干净**，或**被忽略**；
/// - 命令失败 ⇒ 不知道（不得拿猜测填空）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum GitTracking {
    /// 已跟踪，**或**被忽略规则命中 —— 两者的共同结论是「用户不需要处理」。
    ///
    /// 不区分它们是有意的：区分需要额外一次 `git check-ignore`，而两者的用户结论
    /// 完全相同（都不出现在 Git 面板）。YAGNI 优于「更精确但没人消费」的分类。
    Tracked,
    /// 未跟踪且未被忽略 ⇒ **会**出现在 Git 面板（用户需要知道的唯一情况）。
    UntrackedVisible,
}

impl GitTracking {
    /// 是否需要在提示里点名「这些会出现在 Git 面板」。
    #[must_use]
    pub(crate) const fn is_visible_noise(self) -> bool {
        matches!(self, Self::UntrackedVisible)
    }
}

/// 把 `git status --porcelain -z -- <paths>` 的输出归类（**纯函数**，可直接单测）。
///
/// `paths` 是待判定的相对路径；`status_output` 是命令 stdout（可能为空）。
/// 语义：出现在 status 输出里的路径 = 未跟踪可见；不在其中 = 已跟踪或被忽略。
/// 两者在这里**合并**为 [`GitTracking::Tracked`]：对用户而言它们的差别是
/// 「不需要处理」，而 `Ignored` 与 `Tracked` 的区分需要 `check-ignore` 再跑一次 ——
/// 为一条提示多跑一次 git 不值得（YAGNI），且结论相同。
#[must_use]
pub(crate) fn classify_git_tracking(status_output: &str, relative_path: &str) -> GitTracking {
    // porcelain v1 的每条是 `<XY> <path>\0`；这里只关心路径是否出现。
    let hit = status_output
        .split('\0')
        .filter(|entry| !entry.is_empty())
        .any(|entry| {
            // 前 3 字节是 `XY `（含一个空格）；路径从第 4 字节起。
            entry.get(3..).map(str::trim_start) == Some(relative_path)
        });
    if hit {
        GitTracking::UntrackedVisible
    } else {
        GitTracking::Tracked
    }
}

/// 写回集合的指纹（用于「是否实质变化」判定）。
///
/// 用路径集合的稳定排序后哈希：顺序无关、内容无关 —— 内容改了但集合没变时
/// 不重复打扰（用户已经知道这些文件在被动）。
#[must_use]
pub(crate) fn notice_fingerprint(report: &MetadataWriteReport) -> u64 {
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};

    let mut paths: Vec<&str> = report
        .added
        .iter()
        .chain(report.modified.iter())
        .map(String::as_str)
        .collect();
    paths.sort_unstable();
    let mut hasher = DefaultHasher::new();
    paths.hash(&mut hasher);
    hasher.finish()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(root: &Path, relative: &str, body: &str) {
        let path = root.join(relative);
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).expect("mkdir");
        }
        std::fs::write(&path, body).expect("write");
    }

    /// AC1：会话期间**新增**的元数据文件被识别。
    #[test]
    fn added_metadata_files_are_reported() {
        let dir = tempfile::tempdir().expect("tempdir");
        let before = snapshot_metadata(dir.path());

        write(dir.path(), ".factorypath", "<factorypath/>");
        write(dir.path(), ".settings/org.eclipse.jdt.core.prefs", "k=v\n");

        let report = observe_writes(dir.path(), &before);
        assert_eq!(
            report.added,
            vec![".factorypath", ".settings/org.eclipse.jdt.core.prefs"]
        );
        assert!(report.modified.is_empty());
        assert_eq!(report.total(), 2);
    }

    /// AC1：会话期间**修改**的元数据文件被识别（size 变化）。
    #[test]
    fn modified_metadata_files_are_reported() {
        let dir = tempfile::tempdir().expect("tempdir");
        write(dir.path(), ".classpath", "short");
        let before = snapshot_metadata(dir.path());

        write(dir.path(), ".classpath", "much longer content");
        let report = observe_writes(dir.path(), &before);

        assert!(report.added.is_empty());
        assert_eq!(report.modified, vec![".classpath"]);
    }

    /// AC1：**未变**的文件不得被误报 —— 否则每次会话都提示一次，提示会被用户无视。
    #[test]
    fn unchanged_metadata_produces_empty_report() {
        let dir = tempfile::tempdir().expect("tempdir");
        write(dir.path(), ".project", "<projectDescription/>");
        let before = snapshot_metadata(dir.path());

        let report = observe_writes(dir.path(), &before);
        assert!(report.is_empty(), "未变必须为空: {report:?}");
        assert_eq!(report.total(), 0);
    }

    /// 只观测**已知**元数据：用户自己的点文件与普通文件不得进入快照。
    #[test]
    fn unrelated_files_are_not_observed() {
        let dir = tempfile::tempdir().expect("tempdir");
        write(dir.path(), ".env", "SECRET=1");
        write(dir.path(), "pom.xml", "<project/>");
        write(dir.path(), ".idea/workspace.xml", "<x/>");

        let snapshot = snapshot_metadata(dir.path());
        assert!(snapshot.is_empty(), "不得观测无关文件: {snapshot:?}");
    }

    /// 只观测**文件**：`.settings/` 下若出现同名目录，不得被当成元数据文件。
    #[test]
    fn directories_inside_metadata_dir_are_skipped() {
        let dir = tempfile::tempdir().expect("tempdir");
        std::fs::create_dir_all(dir.path().join(".settings/nested")).expect("mkdir");

        let snapshot = snapshot_metadata(dir.path());
        assert!(
            snapshot.keys().all(|k| !k.ends_with("nested")),
            "目录不得进入快照: {snapshot:?}"
        );
    }

    /// 根不存在（项目已删 / 远程路径未挂载）时不得 panic —— 观测失败只是没有观测。
    #[test]
    fn missing_root_yields_empty_snapshot() {
        let dir = tempfile::tempdir().expect("tempdir");
        let absent = dir.path().join("does-not-exist");
        assert!(snapshot_metadata(&absent).is_empty());
    }

    /// 删除不进入报告（语义边界：本报告只描述「写回」，删除是另一件事）。
    #[test]
    fn deletions_are_not_reported() {
        let dir = tempfile::tempdir().expect("tempdir");
        write(dir.path(), ".project", "<x/>");
        let before = snapshot_metadata(dir.path());

        std::fs::remove_file(dir.path().join(".project")).expect("rm");
        let report = observe_writes(dir.path(), &before);

        assert!(report.is_empty(), "删除不得混进写回报告: {report:?}");
    }

    /// 观测器：非 Local 目标**显式不观测**（不假装支持远端）。
    ///
    /// 本模块用 `std::fs` 读项目目录；WSL / SSH 的 `workspace_root` 是远端路径，
    /// 本地读它只会得到空快照 → 静默报告「没有写回」。显式 `None` 比假阴性诚实。
    #[test]
    fn watch_is_local_only() {
        let dir = tempfile::tempdir().expect("tempdir");
        assert!(
            MetadataWatch::new(dir.path(), &ExecTarget::Local).is_some(),
            "Local 必须建立观测器"
        );
        assert!(
            MetadataWatch::new(
                dir.path(),
                &ExecTarget::Wsl {
                    distro: "Ubuntu".into()
                }
            )
            .is_none(),
            "WSL 不得假装观测（远端路径本地读不到）"
        );
    }

    /// 观测器幂等：同一文件集合只报告一次（内容变了但集合没变也不重复打扰）。
    ///
    /// 这条是「多次观测点」的前提：握手后 / 静默后都会 observe，基线必须是**同一次**
    /// 启动前快照，否则第二次会把第一次报过的文件当成新增。
    #[test]
    fn watch_reports_each_file_set_once() {
        let dir = tempfile::tempdir().expect("tempdir");
        let watch = MetadataWatch::new(dir.path(), &ExecTarget::Local).expect("local watch");

        assert!(watch.observe().is_none(), "启动前无写回");

        write(dir.path(), ".factorypath", "<a/>");
        let first = watch.observe().expect("首次写回必须被报告");
        assert_eq!(first.added, vec![".factorypath"]);

        assert!(
            watch.observe().is_none(),
            "同一集合不得重复报告（用户已经知道了）"
        );

        // 集合扩大 ⇒ 该再报一次
        write(dir.path(), ".classpath", "<c/>");
        let second = watch.observe().expect("集合扩大必须重新报告");
        assert_eq!(second.total(), 2, "报告是相对**基线**的全量差异");
    }

    /// 摘要必须含两个计数（added / modified 分别可见），否则「20 条」与「2 条新增」
    /// 在日志里长得一样。
    #[test]
    fn summary_separates_added_from_modified() {
        let report = MetadataWriteReport {
            added: vec!["a".into(), "b".into()],
            modified: vec!["c".into()],
        };
        let summary = report.summary();
        assert!(summary.contains('3'), "总数: {summary}");
        assert!(summary.contains("2 added"), "新增计数: {summary}");
        assert!(summary.contains("1 modified"), "修改计数: {summary}");
    }

    /// AC3：未跟踪且未被忽略的文件必须被点名（它会出现在 Git 面板）。
    ///
    /// 输入形态取自 `git status --porcelain -z`：`?? <path>\0`。
    #[test]
    fn untracked_visible_files_are_flagged() {
        let status = "?? .factorypath\0?? .settings/org.eclipse.jdt.core.prefs\0";
        assert_eq!(
            classify_git_tracking(status, ".factorypath"),
            GitTracking::UntrackedVisible
        );
        assert!(classify_git_tracking(status, ".factorypath").is_visible_noise());
    }

    /// AC3 的反向腿：已跟踪 / 被忽略的文件不得被说成「会出现在 Git 面板」。
    ///
    /// 两者在 porcelain 输出里都是「不存在」，对用户的结论也相同（不需处理），
    /// 故合并为 `Tracked` —— 区分它们需要额外一次 `check-ignore`，收益为零。
    #[test]
    fn tracked_or_ignored_files_are_not_flagged() {
        let status = "?? some-other-file.txt\0";
        assert_eq!(
            classify_git_tracking(status, ".classpath"),
            GitTracking::Tracked
        );
        assert!(!classify_git_tracking(status, ".classpath").is_visible_noise());
    }

    /// 路径必须**逐字**匹配：前缀相同的其他文件不得误命中。
    #[test]
    fn classification_requires_exact_path_match() {
        let status = "?? .factorypath.bak\0";
        assert_eq!(
            classify_git_tracking(status, ".factorypath"),
            GitTracking::Tracked,
            "前缀相同不得当成命中"
        );
    }

    /// 空输出（干净仓库）⇒ 全部视为已跟踪 / 被忽略，不产生提示。
    #[test]
    fn empty_status_output_means_no_visible_noise() {
        assert_eq!(
            classify_git_tracking("", ".factorypath"),
            GitTracking::Tracked
        );
    }

    /// AC4：集合未变时指纹相同（不重复打扰）；集合变了指纹不同（该再提示）。
    #[test]
    fn notice_fingerprint_ignores_order_but_tracks_membership() {
        let a = MetadataWriteReport {
            added: vec![".factorypath".into(), ".classpath".into()],
            modified: vec![],
        };
        let reordered = MetadataWriteReport {
            added: vec![".classpath".into(), ".factorypath".into()],
            modified: vec![],
        };
        assert_eq!(
            notice_fingerprint(&a),
            notice_fingerprint(&reordered),
            "顺序不同但集合相同 ⇒ 不得重复提示"
        );

        let grew = MetadataWriteReport {
            added: vec![".factorypath".into(), ".classpath".into()],
            modified: vec![".project".into()],
        };
        assert_ne!(
            notice_fingerprint(&a),
            notice_fingerprint(&grew),
            "集合实质变化 ⇒ 应重新提示"
        );
    }
}
