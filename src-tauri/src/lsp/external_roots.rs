//! 外部根注册表（子任务 1）：探针执行 + (project, language) 内存缓存快照。
//!
//! 通用模块零语言名（红线 15）：只认探针数据，语言知识留在 builtins。
//! 执行走 `core::exec` 的 collect（红线 1），JavaHome 臂包 spawn_blocking（红线 3）。

use std::collections::HashSet;

use serde::{Deserialize, Serialize};

use crate::common::executor::factory::ExecTarget;

use super::plugin::types::{ExternalRootKind, ExternalRootProbe, ExternalRootProbeOp, LspPlugin};

/// 一条已注册外部根的 DTO（serde camelCase，与前端类型镜像）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalRootDto {
    /// 根分类。
    pub kind: ExternalRootKind,
    /// 展示名。
    pub label: String,
    /// 目标环境内路径串（不互译）。
    pub path: String,
    /// 归属插件语言。
    pub language_id: String,
    /// 路径存在为 true；带 hint 的缺失根为 false。
    pub available: bool,
    /// 不可用提示（仅 available=false 时出现）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hint: RootHint,
}

/// 可选提示文本（标准库 `Option` 的简写别名，仅为字段可读性）。
pub type RootHint = Option<String>;

/// 一次探针快照：根表 + 依赖条目表。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalRootSnapshot {
    /// 项目路径（键的一部分）。
    pub project_path: String,
    /// 语言（键的一部分）。
    pub language_id: String,
    /// 根探针命中的条目（含带 hint 的不可用根）。
    pub roots: Vec<ExternalRootDto>,
    /// 依赖条目探针命中的条目（只收存在者）。
    pub entries: Vec<ExternalRootDto>,
}

impl ExternalRootSnapshot {
    /// 空快照（未声明探针的语言）。
    #[must_use]
    pub fn empty(project_path: &str, language_id: &str) -> Self {
        Self {
            project_path: project_path.to_string(),
            language_id: language_id.to_string(),
            roots: Vec::new(),
            entries: Vec::new(),
        }
    }
}

/// 注册表：按 (project_path, language_id) 分桶的内存缓存，无 TTL、不落盘。
#[derive(Debug, Default)]
pub struct ExternalRootRegistry {
    snapshots: std::sync::Mutex<std::collections::HashMap<(String, String), ExternalRootSnapshot>>,
}

impl ExternalRootRegistry {
    /// 新建空注册表。
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// 取缓存快照（键不存在回 `None`，不报错）。
    #[must_use]
    pub fn get(&self, project_path: &str, language_id: &str) -> Option<ExternalRootSnapshot> {
        let key = (project_path.to_string(), language_id.to_string());
        match self.snapshots.lock() {
            Ok(map) => map.get(&key).cloned(),
            Err(poisoned) => poisoned.into_inner().get(&key).cloned(),
        }
    }

    /// 写入/覆盖缓存快照（force 重探后的落盘点）。
    pub fn put(&self, project_path: &str, language_id: &str, snapshot: ExternalRootSnapshot) {
        let key = (project_path.to_string(), language_id.to_string());
        match self.snapshots.lock() {
            Ok(mut map) => {
                map.insert(key, snapshot);
            }
            Err(poisoned) => {
                poisoned.into_inner().insert(key, snapshot);
            }
        }
    }
}

/// 拼后缀：`base` + `suffix`，两侧分隔符去重；后缀为空时原样返回。
#[must_use]
pub fn join_suffix(base: &str, suffix: &str) -> String {
    if suffix.is_empty() {
        return base.to_string();
    }
    let base_trim = base.trim_end_matches(['/', '\\']);
    let suffix_trim = suffix.trim_start_matches(['/', '\\']);
    if base_trim.is_empty() {
        format!("/{suffix_trim}")
    } else {
        format!("{base_trim}/{suffix_trim}")
    }
}

/// 路径末段（条目 label 的通用推导）：去尾分隔符后取最后一段。
#[must_use]
pub fn path_label(path: &str) -> String {
    let trimmed = path.trim_end_matches(['/', '\\']);
    let last = trimmed.split(['/', '\\']).next_back().unwrap_or("");
    if last.is_empty() {
        trimmed.to_string()
    } else {
        last.to_string()
    }
}

/// 候选转根（三态）：存在 → available；不存在且有 hint → 不可用带提示；
/// 不存在且无 hint → 丢弃（`None`）。`path` 应已拼好 `path_suffix`。
#[must_use]
pub fn candidate_to_root(
    probe: &ExternalRootProbe,
    language_id: &str,
    path: &str,
    exists: bool,
) -> Option<ExternalRootDto> {
    candidate_to_root_with_label(probe, language_id, path, exists, probe.label)
}

/// 同 [`candidate_to_root`]，但展示名由调用方给（用于把版本拼进去）。
#[must_use]
pub fn candidate_to_root_with_label(
    probe: &ExternalRootProbe,
    language_id: &str,
    path: &str,
    exists: bool,
    label: &str,
) -> Option<ExternalRootDto> {
    match (exists, probe.missing_hint) {
        (true, _) => Some(ExternalRootDto {
            kind: probe.kind,
            label: label.to_string(),
            path: path.to_string(),
            language_id: language_id.to_string(),
            available: true,
            hint: None,
        }),
        (false, Some(hint)) => Some(ExternalRootDto {
            kind: probe.kind,
            label: label.to_string(),
            path: path.to_string(),
            language_id: language_id.to_string(),
            available: false,
            hint: Some(hint.to_string()),
        }),
        (false, None) => None,
    }
}

/// 条目转根：kind 固定 DependencyCache，label 取路径末段。
#[must_use]
pub fn entry_to_root(language_id: &str, path: &str) -> ExternalRootDto {
    ExternalRootDto {
        kind: ExternalRootKind::DependencyCache,
        label: path_label(path),
        path: path.to_string(),
        language_id: language_id.to_string(),
        available: true,
        hint: None,
    }
}

/// 展示名 = 静态 label + 版本（若插件声明了版本探针且解析得出）。
///
/// `base` 是本探针**已解析出的候选根**（探针原始输出，未拼 `path_suffix`）——
/// `FileUnderRoot` 形态以它为基准拼相对路径，这样版本文件与根来自同一次探测，
/// 不靠 shell 猜（`$JAVA_HOME` 在 macOS 上通常是空的）。
///
/// 版本探针失败**不**影响根注册（版本是附加信息，不是可用性判据）。
async fn root_label_with_version(
    target: &ExecTarget,
    probe: &ExternalRootProbe,
    base: &str,
) -> String {
    let Some((vp, parse)) = probe.version_probe else {
        return probe.label.to_string();
    };
    let text = match vp {
        super::plugin::types::VersionProbe::Exec { tool, args } => {
            run_probe_text(target, ProbeTextSource::Exec(tool, args), None).await
        }
        super::plugin::types::VersionProbe::Script { body } => {
            run_probe_text(target, ProbeTextSource::Script(body), None).await
        }
        super::plugin::types::VersionProbe::FileUnderRoot { relative } => {
            let path = join_suffix(base.trim(), relative);
            read_text_under(target, &path).await
        }
    };
    match text.as_deref().and_then(parse) {
        Some(version) => format!("{} {version}", probe.label),
        None => probe.label.to_string(),
    }
}

/// 探针文本来源（`root_label_with_version` 内部用，避免重复三份 `match`）。
enum ProbeTextSource<'a> {
    Exec(&'a str, &'a [&'a str]),
    Script(&'a str),
}

/// 执行一条命令/脚本并取 stdout；非零退出或执行失败回 `None`。
async fn run_probe_text(
    target: &ExecTarget,
    source: ProbeTextSource<'_>,
    cwd: Option<&str>,
) -> Option<String> {
    let result = match source {
        ProbeTextSource::Exec(tool, args) => {
            crate::core::exec::collect(target, tool, args, cwd).await
        }
        ProbeTextSource::Script(body) => {
            crate::core::exec::collect_script(target, body, cwd, &[]).await
        }
    };
    result
        .ok()
        .filter(|out| out.exit_code == 0)
        .map(|out| String::from_utf8_lossy(&out.stdout).into_owned())
}

/// 读目标环境里一个**绝对路径**的文本文件（版本文件之类的小文件）。
///
/// 走统一 reader（Local 走 `std::fs` + spawn_blocking，WSL/SSH 走 shell，红线 1/3），
/// 失败（不存在 / 二进制 / 超限）回 `None` —— 版本是附加信息，不值得报错。
async fn read_text_under(target: &ExecTarget, path: &str) -> Option<String> {
    let file = crate::common::file::external::read_external_file(target.clone(), path.to_string())
        .await
        .ok()?;
    if file.is_binary {
        return None;
    }
    Some(file.content)
}

/// 执行一条探针操作，成功返回输出文本；失败（工具缺失/非零退出）回 `None`。
async fn run_probe_op(
    target: &ExecTarget,
    op: &ExternalRootProbeOp,
    cwd: Option<&str>,
) -> Option<String> {
    match op {
        ExternalRootProbeOp::Exec { tool, args } => {
            match crate::core::exec::collect(target, tool, args, cwd).await {
                Ok(out) if out.exit_code == 0 => {
                    Some(String::from_utf8_lossy(&out.stdout).into_owned())
                }
                Ok(out) => {
                    log::debug!(
                        "[external-roots] probe {tool} exited {} - skipped",
                        out.exit_code
                    );
                    None
                }
                Err(e) => {
                    log::debug!("[external-roots] probe {tool} failed ({e}) - skipped");
                    None
                }
            }
        }
        ExternalRootProbeOp::Script { body } => {
            match crate::core::exec::collect_script(target, body, cwd, &[]).await {
                Ok(out) if out.exit_code == 0 => {
                    Some(String::from_utf8_lossy(&out.stdout).into_owned())
                }
                Ok(out) => {
                    log::debug!(
                        "[external-roots] script probe exited {} - skipped",
                        out.exit_code
                    );
                    None
                }
                Err(e) => {
                    log::debug!("[external-roots] script probe failed ({e}) - skipped");
                    None
                }
            }
        }
        ExternalRootProbeOp::JavaHome => {
            let target = target.clone();
            let joined = tokio::task::spawn_blocking(move || {
                crate::lsp::process::resolve_java_home(&target)
            })
            .await;
            match joined {
                Ok(Some(home)) if !home.trim().is_empty() => Some(home),
                Ok(_) => None,
                Err(e) => {
                    log::debug!("[external-roots] java home probe join failed ({e}) - skipped");
                    None
                }
            }
        }
    }
}

/// 存在性判定：目录根用 `test -d`，Archive 文件根用 `test -e`（走 collect）。
async fn path_exists(target: &ExecTarget, path: &str, kind: ExternalRootKind) -> bool {
    let flag = if kind == ExternalRootKind::Archive {
        "-e"
    } else {
        "-d"
    };
    match crate::core::exec::collect(target, "test", &[flag, path], None).await {
        Ok(out) => out.exit_code == 0,
        Err(_) => false,
    }
}

/// 对插件的全部探针执行一次探测，产出快照（不读缓存，由调用方决定分桶与 force）。
pub async fn probe_snapshot(
    target: &ExecTarget,
    project_path: &str,
    language_id: &str,
    plugin: &LspPlugin,
) -> ExternalRootSnapshot {
    let mut roots = Vec::new();
    for probe in &plugin.external_root_probes {
        let Some(output) = run_probe_op(target, &probe.op, None).await else {
            continue;
        };
        for candidate in (probe.parse)(&output) {
            let joined = join_suffix(candidate.trim(), probe.path_suffix);
            if joined.is_empty() {
                continue;
            }
            let exists = path_exists(target, &joined, probe.kind).await;
            // 版本拼进展示名（`JDK 21.0.2` / `Go 1.22.3`）；拿不到版本就用静态 label。
            // 基准用**探针原始候选**（未拼 suffix）：版本文件通常就在 JDK home 下。
            let label = root_label_with_version(target, probe, candidate.trim()).await;
            if let Some(dto) =
                candidate_to_root_with_label(probe, language_id, &joined, exists, &label)
            {
                roots.push(dto);
            }
        }
    }

    let mut entries = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for probe in &plugin.external_dependency_entry_probes {
        let Some(output) = run_probe_op(target, &probe.op, Some(project_path)).await else {
            continue;
        };
        for candidate in (probe.parse)(&output) {
            let joined = join_suffix(candidate.trim(), probe.path_suffix);
            if joined.is_empty() || !seen.insert(joined.clone()) {
                continue;
            }
            if path_exists(target, &joined, ExternalRootKind::DependencyCache).await {
                entries.push(entry_to_root(language_id, &joined));
            }
        }
    }

    ExternalRootSnapshot {
        project_path: project_path.to_string(),
        language_id: language_id.to_string(),
        roots,
        entries,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::lsp::plugin::types::parse_lines;

    #[test]
    fn parse_lines_trims_and_skips_blank_lines() {
        assert_eq!(
            parse_lines("  /a/b \n\n/c \r\n   \n"),
            vec!["/a/b".to_string(), "/c".to_string()]
        );
        assert!(parse_lines("").is_empty());
        assert!(parse_lines("\n\n").is_empty());
    }

    #[test]
    fn join_suffix_cases() {
        assert_eq!(join_suffix("/usr/local/go", "/src"), "/usr/local/go/src");
        assert_eq!(join_suffix("/usr/local/go/", "/src"), "/usr/local/go/src");
        assert_eq!(join_suffix("/usr/local/go", "src"), "/usr/local/go/src");
        assert_eq!(join_suffix("/usr/local/go", ""), "/usr/local/go");
        assert_eq!(join_suffix("/jdk", "/lib/src.zip"), "/jdk/lib/src.zip");
    }

    #[test]
    fn path_label_takes_last_segment() {
        assert_eq!(path_label("/a/b/mod@1.2.3"), "mod@1.2.3");
        assert_eq!(path_label("/a/b/pkg/"), "pkg");
        assert_eq!(path_label("C:\\x\\pkg"), "pkg");
        assert_eq!(path_label("/"), "");
    }

    fn probe_with_hint(hint: Option<&'static str>) -> ExternalRootProbe {
        ExternalRootProbe::exec(
            "tool",
            &["x"],
            ExternalRootKind::SdkStdlib,
            "Label",
            "",
            hint,
        )
    }

    /// 版本拼进展示名：`label + " " + version`；探针失败回退静态 label（不影响根注册）。
    #[tokio::test]
    async fn root_label_appends_version_and_falls_back_when_probe_fails() {
        use crate::lsp::plugin::types::VersionProbe;

        let local = ExecTarget::Local;
        // 有版本探针且命令可用 → `Go 1.xx.y`
        let with_version = probe_with_hint(None).with_version_probe(
            VersionProbe::exec("go", &["version"]),
            crate::lsp::plugin::builtins::parse_go_version_for_test,
        );
        let label = root_label_with_version(&local, &with_version, "").await;
        if label == "Label" {
            // 本机没装 go：回退静态 label 也是正确行为
            assert_eq!(label, "Label");
        } else {
            assert!(label.starts_with("Label "), "实际：{label}");
            assert!(
                label.split(' ').nth(1).unwrap_or("").contains('.'),
                "版本串应形如 1.22.3，实际：{label}"
            );
        }

        // 命令不存在 → 回退静态 label，不报错
        let broken = probe_with_hint(None).with_version_probe(
            VersionProbe::exec("definitely-not-a-real-tool-xyz", &["--version"]),
            crate::lsp::plugin::builtins::parse_go_version_for_test,
        );
        assert_eq!(root_label_with_version(&local, &broken, "").await, "Label");

        // 没声明版本探针 → 静态 label
        assert_eq!(
            root_label_with_version(&local, &probe_with_hint(None), "").await,
            "Label"
        );
    }

    /// `FileUnderRoot` 版本探针：读**基准路径之下**的文件，不依赖 shell / 环境变量。
    ///
    /// 回归（2026-12-17 实测）：Java 曾用 `Script` 形态靠 `$JAVA_HOME` 或
    /// `dirname $(dirname $(command -v java))` 猜 JDK —— macOS 上 `/usr/bin/java` 是 stub，
    /// 猜出 `/usr`，`/usr/release` 不存在 ⇒ 版本永远取不到，树里只显示静态 `JDK`。
    #[tokio::test]
    async fn file_under_root_version_probe_reads_relative_to_base() {
        use crate::lsp::plugin::types::VersionProbe;

        let dir = tempfile::tempdir().expect("tempdir");
        let home = dir.path();
        std::fs::write(home.join("release"), "JAVA_VERSION=\"21.0.2\"\n").unwrap();

        let probe = probe_with_hint(None).with_version_probe(
            VersionProbe::file_under_root("release"),
            crate::lsp::plugin::builtins::parse_java_version_for_test,
        );
        let label =
            root_label_with_version(&ExecTarget::Local, &probe, home.to_str().unwrap()).await;
        assert_eq!(label, "Label 21.0.2");

        // 文件不存在 → 回退静态 label（版本不是可用性判据）
        let missing = probe_with_hint(None).with_version_probe(
            VersionProbe::file_under_root("nope/release"),
            crate::lsp::plugin::builtins::parse_java_version_for_test,
        );
        assert_eq!(
            root_label_with_version(&ExecTarget::Local, &missing, home.to_str().unwrap()).await,
            "Label"
        );
    }

    /// 本机真实 JDK（`java -XshowSettings:properties` 解析出的 home）能读出 `release`。
    ///
    /// 这条用例钉住「真实文件内容可被 `parse_java_version` 解析」—— 上面的用例用
    /// 人造文件，这条走真实 `resolve_java_home` + 真实 `release`。本机没 JDK 时跳过。
    #[tokio::test]
    async fn real_jdk_home_yields_java_version() {
        use crate::lsp::plugin::types::VersionProbe;

        let target = ExecTarget::Local;
        let Some(home) = tokio::task::spawn_blocking({
            let target = target.clone();
            move || crate::lsp::process::resolve_java_home(&target)
        })
        .await
        .ok()
        .flatten() else {
            eprintln!("本机无 JDK，跳过");
            return;
        };
        let probe = probe_with_hint(None).with_version_probe(
            VersionProbe::file_under_root("release"),
            crate::lsp::plugin::builtins::parse_java_version_for_test,
        );
        let label = root_label_with_version(&target, &probe, &home).await;
        assert_ne!(label, "Label", "真实 JDK home={home} 应能读出 release 版本");
        assert!(label.starts_with("Label "), "实际：{label}");
    }

    #[test]
    fn candidate_to_root_three_states() {
        let with_hint = probe_with_hint(Some("install it"));
        let without_hint = probe_with_hint(None);

        let hit = candidate_to_root(&with_hint, "lang", "/exists", true).expect("hit");
        assert!(hit.available);
        assert_eq!(hit.hint, None);
        assert_eq!(hit.label, "Label");
        assert_eq!(hit.kind, ExternalRootKind::SdkStdlib);
        assert_eq!(hit.language_id, "lang");

        let miss_with_hint =
            candidate_to_root(&with_hint, "lang", "/missing", false).expect("miss+hint");
        assert!(!miss_with_hint.available);
        assert_eq!(miss_with_hint.hint.as_deref(), Some("install it"));

        assert!(candidate_to_root(&without_hint, "lang", "/missing", false).is_none());
        assert!(candidate_to_root(&without_hint, "lang", "/exists", true).is_some());
    }

    #[test]
    fn entry_to_root_derives_label_and_kind() {
        let e = entry_to_root("go", "/cache/github.com/pkg/mod@v1");
        assert_eq!(e.kind, ExternalRootKind::DependencyCache);
        assert_eq!(e.label, "mod@v1");
        assert!(e.available);
        assert_eq!(e.hint, None);
    }

    fn snapshot(project: &str, lang: &str, root_path: &str) -> ExternalRootSnapshot {
        ExternalRootSnapshot {
            project_path: project.to_string(),
            language_id: lang.to_string(),
            roots: vec![ExternalRootDto {
                kind: ExternalRootKind::SdkStdlib,
                label: "L".to_string(),
                path: root_path.to_string(),
                language_id: lang.to_string(),
                available: true,
                hint: None,
            }],
            entries: Vec::new(),
        }
    }

    #[test]
    fn registry_buckets_are_isolated_by_project_and_language() {
        let registry = ExternalRootRegistry::new();
        registry.put("projA", "go", snapshot("projA", "go", "/a-go"));
        registry.put("projA", "rust", snapshot("projA", "rust", "/a-rust"));
        registry.put("projB", "go", snapshot("projB", "go", "/b-go"));

        assert_eq!(registry.get("projA", "go").unwrap().roots[0].path, "/a-go");
        assert_eq!(
            registry.get("projA", "rust").unwrap().roots[0].path,
            "/a-rust"
        );
        assert_eq!(registry.get("projB", "go").unwrap().roots[0].path, "/b-go");
        assert!(registry.get("projB", "rust").is_none());
        assert!(registry.get("projC", "go").is_none());
    }

    /// force 语义的存储层：同键 put 覆盖旧快照，其余分桶不受影响。
    #[test]
    fn registry_put_overwrites_same_bucket_only() {
        let registry = ExternalRootRegistry::new();
        registry.put("p", "go", snapshot("p", "go", "/old"));
        registry.put("p", "rust", snapshot("p", "rust", "/rust"));
        registry.put("p", "go", snapshot("p", "go", "/new"));

        assert_eq!(registry.get("p", "go").unwrap().roots[0].path, "/new");
        assert_eq!(registry.get("p", "rust").unwrap().roots[0].path, "/rust");
    }
}
