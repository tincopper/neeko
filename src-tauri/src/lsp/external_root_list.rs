//! 外部根文件列举（子任务 3/4）：门控命中后按目标环境列出文件与目录。
//!
//! - 门控：`root_path` 必须与快照中 available 的根/条目路径精确相等（红线 8）；
//! - 列举：Local 用 `ignore::WalkBuilder`（`spawn_blocking`，红线 3），WSL/SSH 用
//!   `find` argv（经 `core::exec::collect`，红线 1）；
//! - 扩展名过滤 / 排序 / 上限为纯函数（单测覆盖）。

use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use crate::common::executor::factory::ExecTarget;
use crate::core::exec::collect;
use crate::AppError;

use super::external_roots::{ExternalRootDto, ExternalRootSnapshot};
use super::plugin::types::ExternalRootKind;

/// 每个外部根的单次列举文件上限（红线 4：结果远低于 2 MiB JSON 预算）。
pub const MAX_EXTERNAL_FILES_PER_ROOT: usize = 20_000;
/// 默认递归深度（与 Quick Open 项目索引的 12 对齐）。
pub const DEFAULT_EXTERNAL_LIST_DEPTH: u32 = 12;
/// 扫描阶段的总条目硬上限（防病态目录耗尽内存；超限即截断）。
const MAX_SCAN_ENTRIES: usize = 200_000;

/// 一个「缺源码的二进制归档」：路径 + 它的源码 jar 文件名（hover 提示用）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadableArchive {
    /// 二进制归档绝对路径。
    pub path: String,
    /// 下载目标文件名（如 `demo-1.0-sources.jar`）。
    pub sources_name: String,
}

/// 列举结果：绝对路径（目标环境语义）+ 截断标记。/// 列举结果：绝对路径（目标环境语义）+ 截断标记。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalRootListing {
    /// 命中扩展名过滤的文件（绝对路径，已排序去重）。
    pub files: Vec<String>,
    /// 目录（绝对路径，已排序去重；文件树展开用）。
    pub dirs: Vec<String>,
    /// Archive 根在 `subpath` 下的子目录（条目相对路径串，`/` 分隔）。
    pub archive_dirs: Vec<String>,
    /// Archive 根在 `subpath` 下命中扩展名过滤的条目（相对路径串）。
    pub archive_files: Vec<String>,
    /// 该归档内是否存在命中源码扩展名的条目（`false` = 二进制 jar，无源码可看）。
    pub archive_has_sources: bool,
    /// 条目实际来源的归档路径（有 sibling `-sources.jar` 时是它；否则同请求路径）。
    pub archive_source_path: Option<String>,
    /// 无源码的二进制 jar（行尾显示下载图标），附带 hover 提示用的目标文件名。
    ///
    /// 与 `archive_containers` 互补：这里的条目**没有** sibling 源码 jar（否则可展开）。
    pub downloadable_archives: Vec<DownloadableArchive>,
    /// 本身是**可浏览归档**的文件（如 Maven 仓库里的 `.jar`，绝对路径）。
    ///
    /// 与 `files` 互斥：这些文件不是源码叶子，而是「可展开的库」（IDEA 的 jar 模型），
    /// 因此不受源码扩展名过滤影响 —— 否则依赖树里只剩一串空目录。
    pub archive_containers: Vec<String>,
    /// 任一上限（扫描总量 / 文件上限 / 目录上限）触发截断。
    pub truncated: bool,
}

fn normalize_root(path: &str) -> &str {
    path.trim_end_matches(['/', '\\'])
}

/// 门控：`root_path` 必须命中快照中 available 的根或依赖条目（精确相等）。
///
/// Archive 根（如 JDK `src.zip`）由 [`list_root_files`] 分支为首层模块名列举
/// （不是文件系统目录，子路径浏览不支持）。
pub fn authorize_root<'a>(
    snapshot: &'a ExternalRootSnapshot,
    root_path: &str,
) -> Result<&'a ExternalRootDto, AppError> {
    let wanted = normalize_root(root_path);
    let found = snapshot
        .roots
        .iter()
        .chain(snapshot.entries.iter())
        .find(|r| r.available && normalize_root(&r.path) == wanted);
    found.ok_or_else(|| {
        AppError::InvalidInput(format!(
            "root is not a registered external root: {root_path}"
        ))
    })
}

/// 归档文件是否位于某个已注册根之下（`archive_containers` 的门控）。
///
/// 为什么需要：Maven 仓库里的 `.jar` **不是注册表条目**（注册表只登记根与依赖目录），
/// 但它是该根之下的库文件。允许展开它的前提是「仍在该语言已授权的外部根内」——
/// 否则任意绝对路径的 zip 都能被读（红线 8）。包含判定用路径前缀 + 分隔符边界，
/// 不做字符串 `starts_with` 裸比较（`/a/bc` 不得被 `/a/b` 命中）。边界字符跟**根路径
/// 自身的语法**走（见 [`is_boundary_separator`]）：Windows 本地项目的列举结果是 `\` 分隔。
#[must_use]
pub fn is_within_registered_root(snapshot: &ExternalRootSnapshot, archive_path: &str) -> bool {
    let wanted = normalize_root(archive_path);
    snapshot
        .roots
        .iter()
        .chain(snapshot.entries.iter())
        .filter(|r| r.available)
        .any(|r| {
            let root = normalize_root(&r.path);
            !root.is_empty()
                && wanted.len() > root.len()
                && wanted.starts_with(root)
                && is_boundary_separator(root, wanted.as_bytes()[root.len()])
        })
}

/// `root` 之后那个字节是否为**分隔符**：规则跟根路径自身的语法走，不看宿主平台。
///
/// - POSIX 根：只有 `/`。`\` 是 POSIX 文件名里的合法字符 —— 根**旁边**那个名字恰好以根
///   开头的文件（`/repo\evil.jar`）不是根之下的文件，不得放行（红线 8）。
/// - Windows 风格根（盘符 / UNC）：`\` 与 `/` 都是分隔符。写死 `/` 会让 Windows 本地项目
///   的列举结果（`\` 分隔）整体被这道门拒绝（2026-12-19）。
const fn is_boundary_separator(root: &str, byte: u8) -> bool {
    byte == b'/' || (crate::common::file::external::is_windows_style_path(root) && byte == b'\\')
}

/// 路径是否**形似**插件声明的可浏览归档文件（只看扩展名，大小写不敏感）。
///
/// 它是「能不能当归档」的形态判据；**权限**另有 [`is_within_registered_root`]
/// （两件事分开，判定才能各自单测与演进）。
#[must_use]
pub fn looks_like_archive_file(path: &str, archive_extensions: &[&str]) -> bool {
    if archive_extensions.is_empty() {
        return false;
    }
    let exts = super::external_archive::normalize_extensions(archive_extensions);
    super::external_archive::matches_extensions(path, &exts)
}

/// 合成「归档文件根」DTO：路径是归档文件本身，kind 固定 `Archive`。
#[must_use]
pub fn archive_file_root(language_id: &str, archive_path: &str) -> ExternalRootDto {
    ExternalRootDto {
        kind: ExternalRootKind::Archive,
        label: super::external_roots::path_label(archive_path),
        path: archive_path.to_string(),
        language_id: language_id.to_string(),
        available: true,
        hint: None,
    }
}

/// 相对子路径语法校验：拒绝绝对路径、反斜杠、NUL、空段、`.`/`..`（防逃逸，红线 8）。
pub fn validate_subpath(subpath: &str) -> Result<(), AppError> {
    if subpath.is_empty()
        || subpath.starts_with('/')
        || subpath.contains('\\')
        || subpath.contains('\0')
        || subpath
            .split('/')
            .any(|seg| seg.is_empty() || seg == "." || seg == "..")
    {
        return Err(AppError::InvalidInput(format!(
            "invalid external root subpath: {subpath}"
        )));
    }
    Ok(())
}

/// 去重排序 + 上限截断（**不过滤扩展名**，供树视图使用）。
#[must_use]
pub fn cap_sorted(mut paths: Vec<String>, cap: usize) -> (Vec<String>, bool) {
    paths.sort();
    paths.dedup();
    let truncated = paths.len() > cap;
    if truncated {
        paths.truncate(cap);
    }
    (paths, truncated)
}

/// 扩展名过滤 + 去重排序 + 上限截断（纯函数）。
///
/// 扩展名大小写不敏感；无扩展名文件丢弃（语言源码必有扩展名）。`extensions`
/// 为空时不过滤（无语言声明的插件不静默清空）。
#[must_use]
pub fn filter_and_cap_files(
    mut paths: Vec<String>,
    extensions: &[String],
    cap: usize,
) -> (Vec<String>, bool) {
    paths.sort();
    paths.dedup();
    let exts = super::external_archive::normalize_extensions(extensions);
    let mut out: Vec<String> = paths
        .into_iter()
        .filter(|p| super::external_archive::matches_extensions(p, &exts))
        .collect();
    let truncated = out.len() > cap;
    if truncated {
        out.truncate(cap);
    }
    (out, truncated)
}

/// 是否为源码归档（`<stem>-sources.jar`）—— 树里不单列（见 [`split_archive_containers`]
/// 调用处的注释）。
#[must_use]
pub fn is_sources_archive(path: &str) -> bool {
    // 两段判据，各有唯一来源：
    // ① 形态（是不是 jar）：`looks_like_archive_file` 同一套扩展名归一；
    // ② 后缀（是不是 `-sources`）：`sources_sibling_of` 认「已是源码 jar」时返回自身。
    // 两处各写一份后缀判定就会分叉（大小写各判一次，2026-12-17 实测）。
    let p = std::path::Path::new(path);
    let is_jar = p
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("jar"));
    is_jar && crate::lsp::source_download::sources_sibling_of(p).is_some_and(|sibling| sibling == p)
}

/// 把二进制 jar 分成「有 sibling 源码 jar（可展开）」与「缺源码（挂下载图标）」。
///
/// 判据只用**文件列表本身**（`all_files` 里是否有 `<stem>-sources.jar`）——不 stat 磁盘，
/// 因此远程（WSL/SSH）同样成立。sibling 按 `all_files` 的**原串**查找（列举结果是目标
/// 环境语义，不得经宿主 `Path` 重拼）：见
/// [`sources_sibling_str`](crate::lsp::source_download::sources_sibling_str)。
#[must_use]
pub fn partition_archive_containers(
    containers: Vec<String>,
    all_files: &[String],
) -> (Vec<String>, Vec<DownloadableArchive>) {
    let present: std::collections::HashSet<String> = all_files.iter().cloned().collect();
    let mut expandable = Vec::new();
    let mut downloadable = Vec::new();
    for container in containers {
        match crate::lsp::source_download::sources_sibling_str(&container) {
            Some(sibling_str) => {
                if present.contains(&sibling_str) {
                    expandable.push(container);
                } else {
                    let sources_name = std::path::Path::new(&sibling_str)
                        .file_name()
                        .map(|n| n.to_string_lossy().into_owned())
                        .unwrap_or_default();
                    downloadable.push(DownloadableArchive {
                        path: container,
                        sources_name,
                    });
                }
            }
            None => expandable.push(container),
        }
    }
    (expandable, downloadable)
}

/// 把「可浏览归档」文件（`.jar` 等）从普通文件里分出（纯函数）。
///
/// 扩展名大小写不敏感、去重排序；`archive_extensions` 为空时全部留在普通文件里
/// （未声明归档能力的语言行为不变）。
#[must_use]
pub fn split_archive_containers(
    paths: Vec<String>,
    archive_extensions: &[String],
) -> (Vec<String>, Vec<String>) {
    if archive_extensions.is_empty() {
        return (Vec::new(), paths);
    }
    let exts = super::external_archive::normalize_extensions(archive_extensions);
    let mut containers = Vec::new();
    let mut rest = Vec::new();
    for path in paths {
        if super::external_archive::matches_extensions(&path, &exts) {
            containers.push(path);
        } else {
            rest.push(path);
        }
    }
    containers.sort();
    containers.dedup();
    (containers, rest)
}

/// 列举外部根下的文件与目录（按目标环境分发）。
///
/// Archive 根走首层模块名列举（`archive_modules`），不支持子路径浏览（返回 InvalidInput）。
pub async fn list_root_files(
    target: &ExecTarget,
    root: &ExternalRootDto,
    subpath: Option<&str>,
    max_depth: u32,
    extensions: &[String],
    archive_extensions: &[String],
    // 是否按 `extensions` 过滤文件：树 = false（所有文件可见），索引 = true
    // （只收源码，避免 README / testdata 污染 Quick Open）。
    filter_extensions: bool,
) -> Result<ExternalRootListing, AppError> {
    if root.kind == ExternalRootKind::Archive {
        return list_archive(target, &root.path, subpath, extensions).await;
    }
    let root_path = root.path.as_str();
    let (files, dirs, scan_truncated) = match target {
        ExecTarget::Local => {
            let base = match subpath {
                Some(sp) => {
                    validate_subpath(sp)?;
                    // 子路径是 `/` 分隔的相对语法（与目标环境无关），逐段拼到根上：
                    // Windows 本地的列举结果才不会是 `…\repository\com/example` 的混合形态。
                    sp.split('/')
                        .fold(PathBuf::from(root_path), |base, segment| base.join(segment))
                }
                None => PathBuf::from(root_path),
            };
            list_local(base, max_depth).await?
        }
        ExecTarget::Wsl { .. } | ExecTarget::Remote { .. } => {
            let actual = match subpath {
                Some(sp) => {
                    validate_subpath(sp)?;
                    format!("{}/{}", normalize_root(root_path), sp)
                }
                None => normalize_root(root_path).to_string(),
            };
            list_remote(target, &actual, max_depth).await?
        }
    };

    // 可浏览归档（如 `.jar`）从源码过滤里**摘出来**：它们是库，不是叶子文件。
    let (containers, source_files) = split_archive_containers(files.clone(), archive_extensions);
    // `-sources.jar` 是**实现细节**（IDEA 也不把它当独立库列出）：它的内容由二进制
    // jar 的展开呈现。列出来只会让用户看到成对的两个 jar 而不知道该点哪个。
    let containers: Vec<String> = containers
        .into_iter()
        .filter(|p| !is_sources_archive(p))
        .collect();
    // 有 sibling 源码 jar 的才可展开（展开内容来自源码 jar）；没有的挂下载图标。
    // 判据只看文件列表（远程同样成立）。
    let (containers, downloadable_archives) = partition_archive_containers(containers, &files);
    let (filtered, cap_truncated) = if filter_extensions {
        filter_and_cap_files(source_files, extensions, MAX_EXTERNAL_FILES_PER_ROOT)
    } else {
        // 树视图：**所有文件都可见**（`.md` / `.txt` / `.properties` / 无扩展名 …）。
        // 只做去重排序与上限，不按语言源码扩展名丢弃 —— 用户要在库里看到真实内容。
        cap_sorted(source_files, MAX_EXTERNAL_FILES_PER_ROOT)
    };
    let mut sorted_dirs = dirs;
    sorted_dirs.sort();
    sorted_dirs.dedup();
    let dirs_truncated = sorted_dirs.len() > MAX_EXTERNAL_FILES_PER_ROOT;
    if dirs_truncated {
        sorted_dirs.truncate(MAX_EXTERNAL_FILES_PER_ROOT);
    }
    Ok(ExternalRootListing {
        files: filtered,
        dirs: sorted_dirs,
        archive_dirs: Vec::new(),
        archive_files: Vec::new(),
        archive_has_sources: true,
        archive_source_path: None,
        archive_containers: containers,
        downloadable_archives,
        truncated: scan_truncated || cap_truncated || dirs_truncated,
    })
}

/// Archive 根（zip）浏览：`subpath` 为空时列首层（模块名 + 顶层条目），
/// 否则列该条目前缀下的一层子项（IDEA 式包目录展开）。
///
/// 仅 Local 可读（远程归档列举不在首期范围，返回 InvalidInput 明确提示）。
async fn list_archive(
    target: &ExecTarget,
    archive_path: &str,
    subpath: Option<&str>,
    extensions: &[String],
) -> Result<ExternalRootListing, AppError> {
    if !matches!(target, ExecTarget::Local) {
        return Err(AppError::InvalidInput(
            "archive external root listing is only supported on local projects".to_string(),
        ));
    }
    let path = PathBuf::from(archive_path);
    let prefix = subpath.unwrap_or("").to_string();
    let prefix_for_task = prefix.clone();
    let exts = extensions.to_vec();
    let (listing, browsed) = tokio::task::spawn_blocking(move || {
        // 有 sibling sources jar 就浏览它（源码在那边，二进制 jar 自己永远没有 .java）。
        let browsed = super::external_archive::effective_archive(&path);
        let listing = super::external_archive::list_archive(
            &browsed,
            &prefix_for_task,
            &exts,
            super::external_archive::MAX_ARCHIVE_ENTRIES,
        );
        (listing, browsed)
    })
    .await
    .map_err(|e| AppError::Lsp(format!("archive listing task failed: {e}")))?;
    let listing = listing.map_err(AppError::Lsp)?;

    Ok(ExternalRootListing {
        files: Vec::new(),
        dirs: Vec::new(),
        archive_dirs: listing.dirs,
        archive_files: listing.files,
        archive_has_sources: listing.has_sources,
        archive_containers: Vec::new(),
        downloadable_archives: Vec::new(),
        // 条目实际来自哪个归档：有 sibling sources jar 时是它。前端据此把子节点的
        // 归档上下文指向**同一个**归档，读取才会命中同一份源码。
        archive_source_path: Some(browsed.to_string_lossy().into_owned()),
        truncated: listing.truncated,
    })
}

async fn list_local(
    root: PathBuf,
    max_depth: u32,
) -> Result<(Vec<String>, Vec<String>, bool), AppError> {
    tokio::task::spawn_blocking(move || {
        let mut files = Vec::new();
        let mut dirs = Vec::new();
        let mut truncated = false;
        let walker = ignore::WalkBuilder::new(&root)
            .standard_filters(true)
            .require_git(false)
            .follow_links(false)
            .max_depth(Some(max_depth as usize))
            .build();
        for entry in walker.flatten() {
            let path = entry.path();
            if path == root.as_path() {
                continue;
            }
            let Some(ft) = entry.file_type() else {
                continue;
            };
            let Some(s) = path.to_str() else {
                continue;
            };
            if ft.is_dir() {
                dirs.push(s.to_string());
            } else if ft.is_file() {
                files.push(s.to_string());
            }
            if files.len() + dirs.len() >= MAX_SCAN_ENTRIES {
                truncated = true;
                break;
            }
        }
        (files, dirs, truncated)
    })
    .await
    .map_err(|e| AppError::Lsp(format!("external root listing task failed: {e}")))
}

/// 远程列举：两次 `find -type f` / `-type d -print`（POSIX，不依赖 GNU `-printf`）。
///
/// 为什么不用 `-printf '%y %p\n'` 一次拿全：那是 **GNU find 扩展**，BSD find（macOS）
/// 直接报 `-printf: unknown primary or operator` —— 一次调用省一半进程，代价是
/// 「某些远程主机上静默返回空列表」（实测 macOS 上该写法失败）。两次调用多一个进程，
/// 换来的是「任何 POSIX 系统都成立」。
async fn list_remote(
    target: &ExecTarget,
    root: &str,
    max_depth: u32,
) -> Result<(Vec<String>, Vec<String>, bool), AppError> {
    let depth = max_depth.to_string();
    // `-maxdepth` 本身也是 GNU/BSD 都有的扩展（POSIX 无），但 macOS 与 GNU 都支持，
    // 且没有等价的标准写法；保留并在文档里注明前提。
    let (files, files_truncated) =
        find_by_type(target, root, &depth, "f", MAX_SCAN_ENTRIES).await?;
    let remaining = MAX_SCAN_ENTRIES.saturating_sub(files.len());
    let (dirs, dirs_truncated) = find_by_type(target, root, &depth, "d", remaining).await?;
    Ok((files, dirs, files_truncated || dirs_truncated))
}

/// 单类型列举（`find <root> -maxdepth <n> -type <kind> -print`）。
async fn find_by_type(
    target: &ExecTarget,
    root: &str,
    depth: &str,
    kind: &str,
    cap: usize,
) -> Result<(Vec<String>, bool), AppError> {
    if cap == 0 {
        return Ok((Vec::new(), true));
    }
    let args = [root, "-maxdepth", depth, "-type", kind, "-print"];
    let output = collect(target, "find", &args, None)
        .await
        .map_err(|e| AppError::Lsp(format!("external root find failed: {e}")))?;
    let mut out = Vec::new();
    for line in String::from_utf8_lossy(&output.stdout).lines() {
        // `find` 把起点自身也打出来（`-type` 已过滤掉目录时不必然，但保险）。
        if line.is_empty() || line == root {
            continue;
        }
        out.push(line.to_string());
        if out.len() >= cap {
            return Ok((out, true));
        }
    }
    Ok((out, false))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::lsp::external_roots::ExternalRootDto;
    use std::path::Path;

    fn dto(kind: ExternalRootKind, path: &str, available: bool) -> ExternalRootDto {
        ExternalRootDto {
            kind,
            label: "L".to_string(),
            path: path.to_string(),
            language_id: "go".to_string(),
            available,
            hint: None,
        }
    }

    fn snapshot(
        roots: Vec<ExternalRootDto>,
        entries: Vec<ExternalRootDto>,
    ) -> ExternalRootSnapshot {
        ExternalRootSnapshot {
            project_path: "/repo".to_string(),
            language_id: "go".to_string(),
            roots,
            entries,
        }
    }

    /// 列举结果是宿主分隔符的原串（Windows 上是 `\`），而夹具里 `join("a/b")` 会拼出
    /// 混合分隔符 —— 两侧一律按**路径对象**比（`Path::components` 归一），不比字符串。
    fn assert_same_paths(actual: &[String], expected: &[PathBuf], what: &str) {
        let actual: Vec<&Path> = actual.iter().map(String::as_str).map(Path::new).collect();
        let expected: Vec<&Path> = expected.iter().map(PathBuf::as_path).collect();
        assert_eq!(actual, expected, "{what}");
    }

    #[test]
    fn authorize_root_accepts_registered_available_root_or_entry() {
        let snap = snapshot(
            vec![dto(ExternalRootKind::SdkStdlib, "/usr/local/go/src", true)],
            vec![dto(
                ExternalRootKind::DependencyCache,
                "/cache/mod@v1",
                true,
            )],
        );

        assert!(authorize_root(&snap, "/usr/local/go/src").is_ok());
        // 尾斜杠等价
        assert!(authorize_root(&snap, "/usr/local/go/src/").is_ok());
        assert!(authorize_root(&snap, "/cache/mod@v1").is_ok());
    }

    #[test]
    fn authorize_root_rejects_unregistered_and_unavailable_but_allows_archive() {
        let snap = snapshot(
            vec![
                dto(ExternalRootKind::SdkStdlib, "/usr/local/go/src", true),
                dto(ExternalRootKind::SdkStdlib, "/rust/library", false),
                dto(ExternalRootKind::Archive, "/jdk/lib/src.zip", true),
            ],
            vec![],
        );

        let err = authorize_root(&snap, "/etc").expect_err("unregistered must be rejected");
        assert!(err.to_string().contains("not a registered external root"));
        assert!(authorize_root(&snap, "/rust/library").is_err());
        // Archive 根允许（子任务 4：首层模块名列举）
        assert!(authorize_root(&snap, "/jdk/lib/src.zip").is_ok());
    }

    #[test]
    fn is_within_registered_root_uses_path_boundary_not_bare_prefix() {
        let snap = snapshot(
            vec![dto(
                ExternalRootKind::DependencyCache,
                "/home/u/.m2/repository",
                true,
            )],
            vec![],
        );
        assert!(is_within_registered_root(
            &snap,
            "/home/u/.m2/repository/com/example/demo/1.0/demo-1.0.jar"
        ));
        // 边界：同前缀但不是子目录（`repository2`）不得命中
        assert!(!is_within_registered_root(
            &snap,
            "/home/u/.m2/repository2/evil.jar"
        ));
        // 根自身不是「根之下的文件」
        assert!(!is_within_registered_root(&snap, "/home/u/.m2/repository"));
        // 完全无关的绝对路径
        assert!(!is_within_registered_root(&snap, "/etc/evil.jar"));
    }

    /// Windows 本地项目的列举结果是 `\` 分隔：边界字符写死 `/` 时，注册根之下的 jar
    /// 整体被这道门拒绝（jar 展开 / 下载源码都走它）。回归（2026-12-19）。
    ///
    /// 纯字符串语义（红线 13 不受限）：断言的是门控的分隔符规则，不是本机路径形态。
    #[test]
    fn is_within_registered_root_accepts_backslash_boundary_under_windows_style_roots() {
        let m2 = "C:\\Users\\u\\.m2\\repository";
        let snap = snapshot(
            vec![dto(ExternalRootKind::DependencyCache, m2, true)],
            vec![],
        );
        // 列举结果的原生形态
        assert!(is_within_registered_root(
            &snap,
            "C:\\Users\\u\\.m2\\repository\\com\\example\\demo\\1.0\\demo-1.0.jar"
        ));
        // 边界：同前缀但不是子路径
        assert!(!is_within_registered_root(
            &snap,
            "C:\\Users\\u\\.m2\\repository2\\evil.jar"
        ));
        assert!(!is_within_registered_root(
            &snap,
            "C:\\Users\\u\\.m2\\repository-evil.jar"
        ));

        // 根本身用 `/` 写（盘符 + `/` 也是 Windows 风格）：`\` 分隔的列举结果同样在根之下
        let slashed = snapshot(
            vec![dto(
                ExternalRootKind::DependencyCache,
                "C:/Users/u/.m2/repository",
                true,
            )],
            vec![],
        );
        assert!(is_within_registered_root(
            &slashed,
            "C:/Users/u/.m2/repository\\com\\example\\demo-1.0.jar"
        ));

        // UNC 根同理
        let unc = snapshot(
            vec![dto(
                ExternalRootKind::DependencyCache,
                "\\\\server\\share\\m2",
                true,
            )],
            vec![],
        );
        assert!(is_within_registered_root(
            &unc,
            "\\\\server\\share\\m2\\com\\x.jar"
        ));
    }

    /// POSIX 根只认 `/`：`\` 是 POSIX 文件名里的合法字符 —— 根**旁边**那个名字恰好以根
    /// 开头的文件（`/repo\evil.jar`）不得被当成根之下的文件放行（红线 8）。修 Windows
    /// 边界时若简单写成「`/` 或 `\` 都算」，这条就会红。
    #[test]
    fn is_within_registered_root_never_treats_backslash_as_a_boundary_for_posix_roots() {
        let snap = snapshot(
            vec![dto(
                ExternalRootKind::DependencyCache,
                "/home/u/.m2/repository",
                true,
            )],
            vec![],
        );
        assert!(!is_within_registered_root(
            &snap,
            "/home/u/.m2/repository\\evil.jar"
        ));
        assert!(is_within_registered_root(
            &snap,
            "/home/u/.m2/repository/com/x.jar"
        ));
    }

    #[test]
    fn archive_file_root_is_an_archive_dto() {
        let root = archive_file_root("java", "/m2/com/example/demo-1.0.jar");
        assert_eq!(root.kind, ExternalRootKind::Archive);
        assert_eq!(root.label, "demo-1.0.jar");
        assert!(root.available);
    }

    #[test]
    fn validate_subpath_rejects_traversal_and_accepts_nested_relative() {
        assert!(validate_subpath("src/fmt").is_ok());
        assert!(validate_subpath(".").is_err());
        assert!(validate_subpath("../etc").is_err());
        assert!(validate_subpath("a/../b").is_err());
        assert!(validate_subpath("/abs").is_err());
        assert!(validate_subpath("a\\b").is_err());
        assert!(validate_subpath("a//b").is_err());
        assert!(validate_subpath("").is_err());
    }

    #[test]
    fn sources_archive_detection_is_suffix_based() {
        assert!(is_sources_archive("/m2/demo-1.0-sources.jar"));
        assert!(is_sources_archive("/m2/DEMO-1.0-SOURCES.JAR"));
        assert!(!is_sources_archive("/m2/demo-1.0.jar"));
        // 名字里带 sources 但不是后缀：不误判
        assert!(!is_sources_archive("/m2/sources-demo-1.0.jar"));
        assert!(!is_sources_archive("/m2/demo-1.0.zip"));
    }

    /// 大小写不敏感必须在**两个**函数上一致：`is_sources_archive`（树里隐藏）与
    /// `sources_sibling_of`（下载目标推导）不得对同一个名字给出矛盾答案。
    ///
    /// 回归（2026-12-17 实测）：`A-SOURCES.JAR` 被隐藏，但 `sources_sibling_of` 认为它
    /// 不是源码 jar，给它的主 jar 拼出 `A-SOURCES-sources.jar` 下载目标 —— 用户会下到一个
    /// 磁盘上早已存在的同名文件的变体。
    #[test]
    fn sources_suffix_case_folding_is_consistent_across_both_readers() {
        use crate::lsp::source_download::sources_sibling_of;

        for name in [
            "demo-1.0-sources.jar",
            "DEMO-1.0-SOURCES.JAR",
            "Demo-1.0-Sources.Jar",
        ] {
            let path = format!("/m2/{name}");
            assert!(is_sources_archive(&path), "{name} 应被识别为源码归档");
            assert_eq!(
                sources_sibling_of(Path::new(&path)),
                Some(std::path::PathBuf::from(&path)),
                "{name} 的 sibling 应是自身（不叠加 -sources）"
            );
        }
        // 反向：非源码 jar 两边都不得认成源码归档
        for name in ["demo-1.0.jar", "sources-demo-1.0.jar", "demo-1.0.zip"] {
            let path = format!("/m2/{name}");
            assert!(!is_sources_archive(&path), "{name} 不是源码归档");
            assert_ne!(
                sources_sibling_of(Path::new(&path)),
                Some(std::path::PathBuf::from(&path)),
                "{name} 的 sibling 不应是自身"
            );
        }
    }

    #[test]
    fn partition_archive_containers_splits_expandable_from_downloadable() {
        let with_sources = "/m2/com/example/demo/1.0/demo-1.0.jar".to_string();
        let without = "/m2/com/example/other/2.0/other-2.0.jar".to_string();
        let all_files = vec![
            with_sources.clone(),
            "/m2/com/example/demo/1.0/demo-1.0-sources.jar".to_string(),
            without.clone(),
        ];
        let (expandable, downloadable) =
            partition_archive_containers(vec![with_sources.clone(), without.clone()], &all_files);
        // 有 sibling 源码 jar → 可展开
        assert_eq!(expandable, vec![with_sources]);
        // 缺源码 → 挂下载图标，带上目标文件名（供 hover 提示）
        assert_eq!(
            downloadable,
            vec![DownloadableArchive {
                path: without,
                sources_name: "other-2.0-sources.jar".to_string(),
            }]
        );
    }

    /// sibling 的查找必须用文件列表的**原串**，不能拿宿主 `Path` 重拼过的路径去比。
    ///
    /// 回归（2026-12-18 Windows CI）：`sources_sibling_of(..).to_string_lossy()` 是宿主
    /// `Path` 语义 —— Windows 上 `with_file_name` 把最后一段分隔符换成 `\`
    /// （`/m2/demo-1.0.jar` → `/m2\demo-1.0-sources.jar`），与 WSL/SSH `find` 输出的原串
    /// 永不相等 ⇒ 所有 jar 被误判成「缺源码」。同一机制在任意宿主上的可复现形态是
    /// 连续分隔符被归一（`/m2//` → `/m2/`），用它把这条契约钉在三个平台上。
    #[test]
    fn partition_looks_up_the_sources_sibling_in_the_listings_own_string_form() {
        let listed = ["/m2//demo-1.0.jar", "/m2//demo-1.0-sources.jar"].map(str::to_string);
        let (expandable, downloadable) =
            partition_archive_containers(vec![listed[0].clone()], &listed);

        assert_same_paths(
            &expandable,
            &[PathBuf::from("/m2//demo-1.0.jar")],
            "有源码 sibling",
        );
        assert!(
            downloadable.is_empty(),
            "列表里有同形态的 sibling，不得判成缺源码：{downloadable:?}"
        );
    }

    /// 目录层列举：缺源码的 jar 进 `downloadable_archives`、**不**进 `archive_containers`。
    #[tokio::test]
    async fn listing_separates_downloadable_jars_from_expandable_ones() {
        let dir = tempfile::tempdir().expect("tempdir");
        let root = dir.path();
        let version_dir = root.join("com/example/demo/1.0");
        std::fs::create_dir_all(&version_dir).unwrap();
        // 一个有源码 sibling（可展开），一个没有（挂下载图标）
        std::fs::write(version_dir.join("demo-1.0.jar"), b"PK").unwrap();
        std::fs::write(version_dir.join("demo-1.0-sources.jar"), b"PK").unwrap();
        std::fs::write(version_dir.join("other-1.0.jar"), b"PK").unwrap();

        let root_dto = dto(
            ExternalRootKind::DependencyCache,
            root.to_str().unwrap(),
            true,
        );
        let listing = list_root_files(
            &ExecTarget::Local,
            &root_dto,
            None,
            12,
            &["java".to_string()],
            &["jar".to_string()],
            true,
        )
        .await
        .expect("listing");

        assert_same_paths(
            &listing.archive_containers,
            &[version_dir.join("demo-1.0.jar")],
            "有源码 sibling 的 jar 可展开",
        );
        let other_jar = version_dir.join("other-1.0.jar");
        let downloadable: Vec<(&Path, &str)> = listing
            .downloadable_archives
            .iter()
            .map(|d| (Path::new(&d.path), d.sources_name.as_str()))
            .collect();
        assert_eq!(
            downloadable,
            vec![(other_jar.as_path(), "other-1.0-sources.jar")]
        );
    }

    /// IDEA 的交互：树里只列二进制 jar，`-sources.jar` 是内部产物不单列。
    #[tokio::test]
    async fn sources_jar_is_hidden_from_archive_containers() {
        let dir = tempfile::tempdir().expect("tempdir");
        let root = dir.path();
        std::fs::create_dir_all(root.join("com/example/demo/1.0")).unwrap();
        for name in ["demo-1.0.jar", "demo-1.0-sources.jar"] {
            std::fs::write(root.join("com/example/demo/1.0").join(name), b"PK").unwrap();
        }
        let root_dto = dto(
            ExternalRootKind::DependencyCache,
            root.to_str().unwrap(),
            true,
        );
        let listing = list_root_files(
            &ExecTarget::Local,
            &root_dto,
            None,
            12,
            &["java".to_string()],
            &["jar".to_string()],
            true,
        )
        .await
        .expect("listing");

        assert_same_paths(
            &listing.archive_containers,
            &[root.join("com/example/demo/1.0/demo-1.0.jar")],
            "只列二进制 jar；-sources.jar 不得作为独立库出现在树里",
        );
    }

    /// 树视图（`filter_extensions = false`）必须显示库内**全部**文件，不只源码扩展名。
    ///
    /// 索引视图（`true`）保持只收源码 —— 否则 README / testdata 会污染 Quick Open。
    #[tokio::test]
    async fn tree_view_lists_every_file_while_index_filters_extensions() {
        let dir = tempfile::tempdir().expect("tempdir");
        let root = dir.path();
        std::fs::create_dir_all(root.join("pkg")).unwrap();
        for name in ["pkg/a.go", "pkg/README.md", "pkg/LICENSE", "pkg/data.json"] {
            std::fs::write(root.join(name), "x").unwrap();
        }
        let root_dto = dto(ExternalRootKind::SdkStdlib, root.to_str().unwrap(), true);

        // 树：全部文件可见（含无扩展名的 LICENSE）。文件名按路径对象取（Windows 上是 `\`）
        let tree = list_root_files(
            &ExecTarget::Local,
            &root_dto,
            Some("pkg"),
            1,
            &["go".to_string()],
            &[],
            false,
        )
        .await
        .expect("tree listing");
        let names: Vec<&str> = tree
            .files
            .iter()
            .map(String::as_str)
            .map(|p| {
                Path::new(p)
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or(p)
            })
            .collect();
        assert_eq!(names, vec!["LICENSE", "README.md", "a.go", "data.json"]);

        // 索引：只收源码扩展名
        let index = list_root_files(
            &ExecTarget::Local,
            &root_dto,
            Some("pkg"),
            1,
            &["go".to_string()],
            &[],
            true,
        )
        .await
        .expect("index listing");
        assert_eq!(index.files.len(), 1);
        assert!(index.files[0].ends_with("a.go"));
    }

    #[test]
    fn split_archive_containers_pulls_jars_out_of_source_filter() {
        let paths = vec![
            "/m2/guava-33.jar".to_string(),
            "/m2/guava-33-sources.jar".to_string(),
            "/m2/A.JAR".to_string(),
            "/m2/Main.java".to_string(),
        ];
        let (containers, rest) = split_archive_containers(paths, &["jar".to_string()]);
        assert_eq!(
            containers,
            vec![
                "/m2/A.JAR".to_string(),
                "/m2/guava-33-sources.jar".to_string(),
                "/m2/guava-33.jar".to_string()
            ]
        );
        assert_eq!(rest, vec!["/m2/Main.java".to_string()]);

        // 未声明归档扩展名：行为不变（全部留在普通文件里）
        let (containers, rest) = split_archive_containers(vec!["/r/a.jar".to_string()], &[]);
        assert!(containers.is_empty());
        assert_eq!(rest, vec!["/r/a.jar".to_string()]);
    }

    /// Maven 仓库根：`.jar` 不得被源码扩展名过滤吃掉，必须作为可展开库返回。
    #[tokio::test]
    async fn dependency_cache_root_surfaces_jars_as_archive_containers() {
        let dir = tempfile::tempdir().expect("tempdir");
        let root = dir.path();
        std::fs::create_dir_all(root.join("com/example/demo/1.0")).unwrap();
        std::fs::write(root.join("com/example/demo/1.0/demo-1.0.jar"), b"PK").unwrap();
        std::fs::write(
            root.join("com/example/demo/1.0/demo-1.0-sources.jar"),
            b"PK",
        )
        .unwrap();

        let root_dto = dto(
            ExternalRootKind::DependencyCache,
            root.to_str().unwrap(),
            true,
        );
        let listing = list_root_files(
            &ExecTarget::Local,
            &root_dto,
            None,
            12,
            &["java".to_string()],
            &["jar".to_string()],
            true,
        )
        .await
        .expect("dependency root listing");

        // IDEA 的交互：`-sources.jar` 不单列，只列二进制 jar（源码由它展开呈现）。
        assert_eq!(listing.archive_containers.len(), 1);
        assert!(listing.archive_containers[0].ends_with("demo-1.0.jar"));
        assert!(!listing.archive_containers[0].contains("-sources"));
        // 关键回归：它们**不能**同时出现在源码文件里（否则会被当普通文件打开）
        assert!(listing.files.is_empty());
    }

    #[test]
    fn filter_and_cap_files_case_insensitive_sorted_and_dropped_extensionless() {
        let paths = vec![
            "/r/b.go".to_string(),
            "/r/A.GO".to_string(),
            "/r/c.txt".to_string(),
            "/r/Makefile".to_string(),
            "/r/a.go".to_string(),
        ];
        let exts = vec!["go".to_string()];
        let (out, truncated) = filter_and_cap_files(paths, &exts, 100);
        assert!(!truncated);
        assert_eq!(
            out,
            vec![
                "/r/A.GO".to_string(),
                "/r/a.go".to_string(),
                "/r/b.go".to_string()
            ]
        );
    }

    #[test]
    fn filter_and_cap_files_truncates_at_cap_and_sets_flag() {
        let paths: Vec<String> = (0..10).map(|i| format!("/r/{i}.rs")).collect();
        let exts = vec![".rs".to_string()];
        let (out, truncated) = filter_and_cap_files(paths, &exts, 3);
        assert!(truncated);
        assert_eq!(out.len(), 3);
        assert_eq!(out[0], "/r/0.rs");
    }

    #[test]
    fn filter_and_cap_files_empty_extensions_keeps_all() {
        let paths = vec!["/r/a".to_string(), "/r/b".to_string()];
        let (out, truncated) = filter_and_cap_files(paths, &[], 10);
        assert!(!truncated);
        assert_eq!(out.len(), 2);
    }

    #[tokio::test]
    async fn local_listing_lists_files_and_dirs_under_root() {
        let dir = tempfile::tempdir().expect("tempdir");
        let root = dir.path();
        std::fs::create_dir_all(root.join("pkg/sub")).unwrap();
        std::fs::write(root.join("pkg/a.go"), "package pkg\n").unwrap();
        std::fs::write(root.join("pkg/sub/b.go"), "package sub\n").unwrap();
        std::fs::write(root.join("pkg/README.md"), "doc\n").unwrap();

        let root_dto = dto(ExternalRootKind::SdkStdlib, root.to_str().unwrap(), true);
        let listing = list_root_files(
            &ExecTarget::Local,
            &root_dto,
            None,
            12,
            &["go".to_string()],
            &[],
            true,
        )
        .await
        .expect("listing");

        assert_eq!(listing.files.len(), 2);
        assert!(listing.files.iter().all(|p| p.ends_with(".go")));
        // 「绝对路径」按路径对象判：Windows 上是 `C:\…`，不以 `/` 开头
        assert!(
            listing.files.iter().all(|p| Path::new(p).starts_with(root)),
            "列举结果必须都是根下的绝对路径：{:?}",
            listing.files
        );
        assert!(listing.dirs.iter().any(|p| p.ends_with("pkg")));
        assert!(listing.dirs.iter().any(|p| p.ends_with("sub")));
        assert!(!listing.truncated);
    }

    #[tokio::test]
    async fn local_listing_with_subpath_and_depth_one_only_returns_direct_children() {
        let dir = tempfile::tempdir().expect("tempdir");
        let root = dir.path();
        std::fs::create_dir_all(root.join("src/fmt")).unwrap();
        std::fs::write(root.join("src/fmt/print.go"), "package fmt\n").unwrap();
        std::fs::write(root.join("src/main.go"), "package main\n").unwrap();

        let root_dto = dto(ExternalRootKind::SdkStdlib, root.to_str().unwrap(), true);
        let listing = list_root_files(
            &ExecTarget::Local,
            &root_dto,
            Some("src"),
            1,
            &["go".to_string()],
            &[],
            true,
        )
        .await
        .expect("listing");

        assert_same_paths(
            &listing.files,
            &[root.join("src/main.go")],
            "深度 1 只收直接子文件",
        );
        assert_same_paths(
            &listing.dirs,
            &[root.join("src/fmt")],
            "深度 1 只收直接子目录",
        );
    }

    /// 子路径按 `/` 分隔（与目标环境无关的相对语法），拼到根上时**逐段**拼：Windows 本地
    /// 的列举结果才不会是 `…\repository\com/example\demo.go` 的混合形态。
    ///
    /// 本条断言的就是**形态**（分隔符归一），所以比字符串：期望值用逐段 `join` 拼出宿主
    /// 原生分隔符。
    #[tokio::test]
    async fn local_listing_joins_multi_segment_subpath_with_native_separators() {
        let dir = tempfile::tempdir().expect("tempdir");
        let root = dir.path();
        let file = root.join("com").join("example").join("demo.go");
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, "package com\n").unwrap();

        let root_dto = dto(ExternalRootKind::SdkStdlib, root.to_str().unwrap(), true);
        let listing = list_root_files(
            &ExecTarget::Local,
            &root_dto,
            Some("com/example"),
            1,
            &["go".to_string()],
            &[],
            true,
        )
        .await
        .expect("listing");

        assert_eq!(listing.files, vec![file.to_str().unwrap().to_string()]);
    }
    #[tokio::test]
    async fn archive_root_lists_modules_then_browses_into_module_and_package() {
        let dir = tempfile::tempdir().expect("tempdir");
        let archive = dir.path().join("src.zip");
        let file = std::fs::File::create(&archive).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        let opts = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Stored);
        for name in [
            "java.base/java/lang/String.java",
            "java.base/java/lang/System.java",
            "java.base/java/util/List.java",
            "java.sql/java/sql/Connection.java",
        ] {
            writer.start_file(name, opts).unwrap();
            use std::io::Write as _;
            writer.write_all(b"class X {}\n").unwrap();
        }
        writer.finish().unwrap();

        let root_dto = dto(ExternalRootKind::Archive, archive.to_str().unwrap(), true);

        // 首层：模块名 + 模块目录（模块行可展开）
        let listing = list_root_files(
            &ExecTarget::Local,
            &root_dto,
            None,
            12,
            &["java".to_string()],
            &[],
            true,
        )
        .await
        .expect("archive root listing");
        // 首层目录即模块名（`archive_dirs` 已经是模块这一层的唯一表达，
        // 不再另给一份 `archive_modules` 投影 —— 两份表示必然漂移）。
        assert_eq!(
            listing.archive_dirs,
            vec!["java.base".to_string(), "java.sql".to_string()]
        );
        assert!(listing.archive_files.is_empty());
        assert!(!listing.truncated);

        // 模块层：只有 `java` 包目录
        let module = list_root_files(
            &ExecTarget::Local,
            &root_dto,
            Some("java.base"),
            1,
            &["java".to_string()],
            &[],
            true,
        )
        .await
        .expect("module listing");
        assert_eq!(module.archive_dirs, vec!["java.base/java".to_string()]);

        // 包层：`.java` 叶子（IDEA 式逐层展开）
        let pkg = list_root_files(
            &ExecTarget::Local,
            &root_dto,
            Some("java.base/java/lang"),
            1,
            &["java".to_string()],
            &[],
            true,
        )
        .await
        .expect("package listing");
        assert_eq!(
            pkg.archive_files,
            vec![
                "java.base/java/lang/String.java".to_string(),
                "java.base/java/lang/System.java".to_string()
            ]
        );

        // 越界前缀仍被拒（红线 8）
        assert!(list_root_files(
            &ExecTarget::Local,
            &root_dto,
            Some("../etc"),
            1,
            &["java".to_string()],
            &[],
            true,
        )
        .await
        .is_err());
    }
}
