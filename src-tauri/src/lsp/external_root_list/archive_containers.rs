//! External archive container classification and root synthesis.

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::lsp::external_roots::ExternalRootDto;
use crate::lsp::plugin::types::ExternalRootKind;

/// 一个「缺源码的二进制归档」：路径 + 它的源码 jar 文件名（hover 提示用）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadableArchive {
    /// 二进制归档绝对路径。
    pub path: String,
    /// 下载目标文件名（如 `demo-1.0-sources.jar`）。
    pub sources_name: String,
}

/// 路径是否形似插件声明的可浏览归档文件（只看扩展名，大小写不敏感）。
///
/// 它是「能不能当归档」的形态判据；**权限**另有
/// [`crate::lsp::external_root_list::is_within_registered_root`]（两件事分开，判定才能各自单测与演进）。
#[must_use]
pub fn looks_like_archive_file(path: &str, archive_extensions: &[&str]) -> bool {
    if archive_extensions.is_empty() {
        return false;
    }
    let exts = crate::lsp::external_archive::normalize_extensions(archive_extensions);
    crate::lsp::external_archive::matches_extensions(path, &exts)
}

/// 合成「归档文件根」DTO：路径是归档文件本身，kind 固定 `Archive`。
#[must_use]
pub fn archive_file_root(language_id: &str, archive_path: &str) -> ExternalRootDto {
    ExternalRootDto {
        kind: ExternalRootKind::Archive,
        label: crate::lsp::external_roots::path_label(archive_path),
        path: archive_path.to_string(),
        language_id: language_id.to_string(),
        available: true,
        hint: None,
    }
}

/// 是否为源码归档（`<stem>-sources.jar`）—— 树里不单列（见 [`split_archive_containers`]
/// 调用处的注释）。
#[must_use]
pub fn is_sources_archive(path: &str) -> bool {
    // 两段判据，各有唯一来源：
    // ① 形态（是不是 jar）：`looks_like_archive_file` 同一套扩展名归一；
    // ② 后缀（是不是 `-sources`）：`sources_sibling_of` 认「已是源码 jar」时返回自身。
    let p = Path::new(path);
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
                    let sources_name = Path::new(&sibling_str)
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
    let exts = crate::lsp::external_archive::normalize_extensions(archive_extensions);
    let mut containers = Vec::new();
    let mut rest = Vec::new();
    for path in paths {
        if crate::lsp::external_archive::matches_extensions(&path, &exts) {
            containers.push(path);
        } else {
            rest.push(path);
        }
    }
    containers.sort();
    containers.dedup();
    (containers, rest)
}
