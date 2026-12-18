//! 外部库**归档成员浏览**（JDK `src.zip` / Maven `-sources.jar`）。
//!
//! 为什么需要：归档根（`ExternalRootKind::Archive`）在文件系统里只是一个文件，
//! 列目录拿不到内容；而 JDK / 依赖源码恰恰全在 zip 里。IDEA 的做法是把归档当
//! 可浏览的库（展开成包目录 + `.java` 叶子），本模块提供该能力的纯逻辑面：
//! 条目语法校验、按前缀列子项、读取条目、落盘到语言声明的缓存目录。
//!
//! **零语言名**（红线 15）：模块前缀语义来自注册表根分类（`Archive` = 模块前缀），
//! 缓存目录与归档扩展名来自插件数据（`LspPlugin::archive_cache_subdir` /
//! `archive_extensions`）。本模块只做「zip 里有什么」。

use std::io::Read;
use std::path::{Path, PathBuf};

use crate::common::executor::factory::ExecTarget;
use crate::lsp::plugin::types::{ArchiveMaterializeRequest, ArchiveMaterializer};
use crate::AppError;

/// 单次归档列举的条目上限（红线 4：远低于 2 MiB JSON 预算）。
pub const MAX_ARCHIVE_ENTRIES: usize = 20_000;

/// 单个归档条目的读取上限（与外部只读通道 512 KiB 同源，红线 4）。
pub const MAX_ARCHIVE_ENTRY_READ_BYTES: u64 = 512 * 1024;

/// 归档缓存根：`~/.neeko/<subdir>`（与插件既有源码缓存布局同源）。
#[must_use]
pub fn cache_root(subdir: &str) -> PathBuf {
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    home.join(".neeko").join(subdir)
}

/// 归档内条目路径语法校验：相对、无 `..`、无反斜杠、无 NUL、无空段。
///
/// 条目名来自归档本身（不是用户输入），但归档内容不可信：任何能让落盘目标逃出
/// 缓存根的形态都必须拒绝（红线 8）。
pub fn validate_entry(entry: &str) -> Result<(), String> {
    if entry.is_empty()
        || entry.starts_with('/')
        || entry.contains('\\')
        || entry.contains('\0')
        || entry
            .split('/')
            .any(|seg| seg.is_empty() || seg == "." || seg == "..")
    {
        return Err(format!("invalid archive entry: {entry}"));
    }
    Ok(())
}

/// 归档列举结果（条目为**相对归档根的路径串**，`/` 分隔）。
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ArchiveListing {
    /// 子目录（如 `java.base/java`）。
    pub dirs: Vec<String>,
    /// 命中扩展名过滤的文件（如 `java.base/java/lang/String.java`）。
    pub files: Vec<String>,
    /// 归档内**是否存在**命中源码扩展名的条目（整个归档，不只当前 prefix）。
    ///
    /// 用于「无源码的二进制 jar」的明确提示：IDEA 会反编译 `.class`，Neeko 不反编译，
    /// 因此这类归档展开时给出一条禁用提示而不是一串空包目录（PRD R4-5）。
    pub has_sources: bool,
    /// 触发条目上限。
    pub truncated: bool,
}

/// 条目名归一：去 `./` 与前导 `/`，去尾 `/`（目录占位条目）。
fn normalize_entry(name: &str) -> &str {
    name.trim_start_matches("./")
        .trim_start_matches('/')
        .trim_end_matches('/')
}

/// 取 `entry` 相对 `prefix` 的第一段（`prefix` 为空 = 归档根）。
///
/// 返回 `(child_segment, is_leaf)`；不在 `prefix` 之下返回 `None`。
fn child_of<'a>(entry: &'a str, prefix: &str) -> Option<(&'a str, bool)> {
    let rest = if prefix.is_empty() {
        entry
    } else {
        entry.strip_prefix(prefix)?.strip_prefix('/')?
    };
    if rest.is_empty() {
        return None;
    }
    match rest.split_once('/') {
        Some((head, _)) => Some((head, false)),
        None => Some((rest, true)),
    }
}

/// 扩展名（小写，不含点）；无扩展名返回 `None`。
///
/// 取**最后一段**（路径或归档条目均可）：`a/b/C.JAR` → `jar`。
fn extension_of(name: &str) -> Option<String> {
    let last = name.rsplit(['/', '\\']).next().unwrap_or(name);
    let (_, ext) = last.rsplit_once('.')?;
    (!ext.is_empty()).then(|| ext.to_ascii_lowercase())
}

/// 规范化扩展名集合：去前导点、统一小写（调用方只需传一次，后续判定零分配）。
///
/// 为什么集中：插件声明的扩展名（`["jar"]` / `["java"]`）与磁盘上的实际大小写
/// （`A.JAR`）必须用**同一套归一规则**比较，否则 `A.JAR` 在一处被当成归档、在另一处
/// 被当成普通文件（2026-12-17 实测：`-sources` 判据分叉导致同类缺陷）。
#[must_use]
pub fn normalize_extensions(exts: &[impl AsRef<str>]) -> Vec<String> {
    exts.iter()
        .map(|e| e.as_ref().trim_start_matches('.').to_ascii_lowercase())
        .collect()
}

/// 路径/条目名的扩展名是否命中**已规范化**的扩展名集合（大小写不敏感）。
///
/// `exts` 必须来自 [`normalize_extensions`]；空集合 = 全部命中（无声明不静默清空）。
/// 这是「扩展名判定」的**唯一实现**：`looks_like_archive_file` /
/// `filter_and_cap_files` / `split_archive_containers` / `list_children` 全部走它。
#[must_use]
pub fn matches_extensions(name: &str, normalized_exts: &[String]) -> bool {
    if normalized_exts.is_empty() {
        return true;
    }
    extension_of(name).is_some_and(|ext| normalized_exts.contains(&ext))
}

/// 列出归档在 `prefix` 下的**一层**子项（纯函数，供 zip 读取与单测共用）。
///
/// 目录在前（字典序）、文件在后（字典序）。**不按扩展名过滤**：归档里除了 `.java`
/// 还有 `META-INF/MANIFEST.MF`、`module-info.class`、资源文件 —— 用户要在树里看到
/// 全部条目（IDEA 的 jar 视图同样列出所有条目）。`extensions` 只用于判定
/// `has_sources`（该归档是否附带源码），不参与过滤。
///
/// **zip 的目录条目（`foo/`）不是文件**：它们只是显式记录目录的元数据，真实条目
/// 在其下。必须丢弃而不是当作叶子 —— 否则 `foo/` 归一化成 `foo` 后既进 `files`
/// （作为叶子）又因 `foo/bar.java` 进 `dirs`，前端会为同一路径生成**两个 id 相同**
/// 的节点 ⇒ React key 冲突 ⇒ 两行叠在同一个 `translateY`（2026-12-17 实测：
/// hutool jar 展开后 `META-INF` / `cn` 各显示两份且互相覆盖）。
pub fn list_children(
    entries: impl IntoIterator<Item = String>,
    prefix: &str,
    extensions: &[String],
    cap: usize,
) -> ArchiveListing {
    let exts = normalize_extensions(extensions);
    let names: Vec<String> = entries.into_iter().collect();
    let matches_ext = |name: &str| matches_extensions(name, &exts);
    // 整个归档是否存在源码条目（决定「无源码 jar」提示，与当前 prefix 无关）。
    let has_sources = names
        .iter()
        .filter(|raw| !raw.ends_with('/'))
        .any(|raw| matches_ext(normalize_entry(raw).rsplit('/').next().unwrap_or("")));

    let mut dirs: std::collections::BTreeSet<String> = std::collections::BTreeSet::new();
    let mut files: std::collections::BTreeSet<String> = std::collections::BTreeSet::new();
    let mut truncated = false;

    for raw in names {
        // 目录条目（`META-INF/`）：显式目录记录，不是叶子。见函数文档。
        if raw.ends_with('/') {
            continue;
        }
        let entry = normalize_entry(&raw);
        if entry.is_empty() {
            continue;
        }
        let Some((child, is_leaf)) = child_of(entry, prefix) else {
            continue;
        };
        if is_leaf {
            // 不过滤：归档内所有条目都可见（源码 / class / 资源 / MANIFEST）。
            files.insert(entry.to_string());
        } else {
            dirs.insert(
                format!("{prefix}/{child}")
                    .trim_start_matches('/')
                    .to_string(),
            );
        }
        if dirs.len() + files.len() >= cap {
            truncated = true;
            break;
        }
    }

    ArchiveListing {
        dirs: dirs.into_iter().collect(),
        files: files.into_iter().collect(),
        has_sources,
        truncated,
    }
}

/// 实际要浏览的归档：若存在**同目录的 `<stem>-sources.jar`**，用它（源码在这里）。
///
/// 为什么必须这样解析：Maven 把源码放在与二进制 jar **并列**的 sibling 里，二进制 jar
/// 自己永远没有 `.java`。若直接读二进制 jar，`has_sources` 恒 false ⇒ 下载完源码后
/// 树里仍然显示「无源码」并继续给下载按钮（下载→仍无源码→再下载的死循环）。
#[must_use]
pub fn effective_archive(archive: &Path) -> PathBuf {
    match crate::lsp::source_download::sources_sibling_of(archive) {
        Some(sibling) if sibling.is_file() => sibling,
        _ => archive.to_path_buf(),
    }
}

/// 读 zip 条目原始字节（不存在返回 `Ok(None)`）。调用方须放进 `spawn_blocking`。
pub fn read_entry_bytes(archive: &Path, entry: &str) -> Result<Option<Vec<u8>>, String> {
    validate_entry(entry)?;
    let file = std::fs::File::open(archive)
        .map_err(|e| format!("failed to open archive {}: {e}", archive.display()))?;
    let mut zip = zip::ZipArchive::new(file)
        .map_err(|e| format!("failed to read archive {}: {e}", archive.display()))?;
    let Ok(mut handle) = zip.by_name(entry) else {
        return Ok(None);
    };
    let mut bytes = Vec::new();
    handle
        .read_to_end(&mut bytes)
        .map_err(|e| format!("failed to read {entry} from {}: {e}", archive.display()))?;
    Ok(Some(bytes))
}

/// 列 zip 归档在 `prefix` 下的子项。调用方须放进 `spawn_blocking`。
pub fn list_archive(
    archive: &Path,
    prefix: &str,
    extensions: &[String],
    cap: usize,
) -> Result<ArchiveListing, String> {
    if !prefix.is_empty() {
        validate_entry(prefix)?;
    }
    let file = std::fs::File::open(archive)
        .map_err(|e| format!("failed to open archive {}: {e}", archive.display()))?;
    let zip = zip::ZipArchive::new(file)
        .map_err(|e| format!("failed to read archive {}: {e}", archive.display()))?;
    let names: Vec<String> = zip.file_names().map(ToString::to_string).collect();
    Ok(list_children(names, prefix, extensions, cap))
}

/// 归档条目读取结果：真实文件路径 + 文本（IPC 直供编辑器）。
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveEntryContent {
    /// 落盘后的真实文件绝对路径（tab 身份与读取地址同源）。
    pub path: String,
    /// 源码文本（UTF-8；二进制条目按 `is_binary` 标记并给空内容）。
    pub content: String,
    /// 字节数。
    pub size: u64,
    /// 是否为二进制条目（归档里的图片/class 等）。
    pub is_binary: bool,
}

/// 读归档条目：落盘（经插件声明的实现）后读文本，返回真实路径 + 内容。
///
/// 只支持 Local：远程归档的落盘要经目标环境执行，不在首期范围（明确报错而非静默空）。
pub async fn read_entry(
    target: &ExecTarget,
    archive: &str,
    entry: &str,
    materializer: ArchiveMaterializer,
    cache_root: std::path::PathBuf,
    max_bytes: u64,
) -> Result<ArchiveEntryContent, AppError> {
    if !matches!(target, ExecTarget::Local) {
        return Err(AppError::InvalidInput(
            "archive entry reading is only supported on local projects".to_string(),
        ));
    }
    validate_entry(entry).map_err(AppError::InvalidInput)?;
    // 与列举同源：有 sibling `-sources.jar` 就从它取条目（源码在那边）。
    let archive_path = effective_archive(&PathBuf::from(archive));
    let entry_owned = entry.to_string();
    let materialized = tokio::task::spawn_blocking(move || {
        let request = ArchiveMaterializeRequest {
            archive: &archive_path,
            entry: &entry_owned,
            cache_root: &cache_root,
        };
        materializer(&request)
    })
    .await
    .map_err(|e| AppError::Lsp(format!("archive entry task failed: {e}")))?
    .map_err(AppError::Lsp)?;

    crate::common::file::reader::read_file(
        crate::common::file::reader::FileAccessScope::Trusted,
        crate::common::file::reader::FileReadRequest {
            address: crate::common::file::reader::FileAddress::absolute(
                ExecTarget::Local,
                materialized.to_string_lossy().into_owned(),
            ),
            max_bytes: Some(max_bytes),
            oversize: crate::common::file::reader::OversizePolicy::Reject,
            detect_binary: true,
        },
    )
    .await
    .map(|content| ArchiveEntryContent {
        path: content.path,
        content: content.content,
        size: content.size,
        is_binary: content.is_binary,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write as _;

    fn zip_with(tmp: &std::path::Path, name: &str, entries: &[(&str, &str)]) -> std::path::PathBuf {
        let path = tmp.join(name);
        let file = std::fs::File::create(&path).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        let opts = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Stored);
        for (entry, body) in entries {
            writer.start_file(*entry, opts).unwrap();
            writer.write_all(body.as_bytes()).unwrap();
        }
        writer.finish().unwrap();
        path
    }

    /// zip 的**目录条目**（`META-INF/`）不得同时进 `dirs` 与 `files`。
    ///
    /// 回归（2026-12-17 实测）：`META-INF/` 归一化成 `META-INF` 后被 `child_of`
    /// 判成叶子 ⇒ 进 `files`；同一条 `META-INF/maven/…` 又让它进 `dirs`。
    /// 前端为同一路径生成两个 id 相同的节点 ⇒ React key 冲突 ⇒ 两行叠在同一个
    /// `translateY`（截图里 `META-INF` / `cn` 各显示两份且互相覆盖）。
    #[test]
    fn directory_entries_are_not_listed_as_files() {
        let entries = vec![
            "META-INF/".to_string(),
            "META-INF/MANIFEST.MF".to_string(),
            "META-INF/maven/pom.properties".to_string(),
            "cn/".to_string(),
            "cn/hutool/".to_string(),
            "cn/hutool/core/StrUtil.java".to_string(),
            "root.txt".to_string(),
        ];
        let listing = list_children(entries, "", &["java".to_string()], 1000);
        // 目录只出现在 dirs，且不重复
        assert_eq!(listing.dirs, vec!["META-INF", "cn"]);
        // 文件只有真正的叶子（无 `META-INF` / `cn`）
        assert_eq!(listing.files, vec!["root.txt"]);
        // 关键判据：两个集合不相交（交集非空即 key 冲突回归）
        for dir in &listing.dirs {
            assert!(
                !listing.files.contains(dir),
                "目录 {dir} 不得同时作为文件出现"
            );
        }
    }

    /// 嵌套前缀下同样成立：`cn/` 目录条目不能让 `cn` 变成叶子。
    #[test]
    fn directory_entries_are_ignored_under_prefix() {
        let entries = vec![
            "cn/".to_string(),
            "cn/hutool/".to_string(),
            "cn/hutool/A.java".to_string(),
        ];
        let listing = list_children(entries, "cn", &["java".to_string()], 1000);
        assert_eq!(listing.dirs, vec!["cn/hutool"]);
        assert!(listing.files.is_empty(), "实际：{:?}", listing.files);
    }

    /// 本机真实 sources jar（有则跑）：首层 dirs 与 files 必须**不相交**。
    ///
    /// 这条走真实 zip 的目录条目，钉住「目录条目不是叶子」在真实数据上成立。
    #[test]
    fn real_sources_jar_first_level_has_no_duplicate_entries() {
        let home = std::env::var("HOME").unwrap_or_default();
        let jar = std::path::PathBuf::from(home)
            .join(".m2/repository/cn/hutool/hutool-core/5.8.22/hutool-core-5.8.22-sources.jar");
        if !jar.exists() {
            eprintln!("本机无该 sources jar，跳过");
            return;
        }
        let listing = list_archive(&jar, "", &["java".to_string()], MAX_ARCHIVE_ENTRIES)
            .expect("list archive");
        for dir in &listing.dirs {
            assert!(
                !listing.files.contains(dir),
                "{} 同时出现在 dirs 与 files ⇒ 前端 key 冲突",
                dir
            );
        }
        // 真实 zip 里有显式目录条目（META-INF/、cn/），它们必须只算目录
        assert!(listing.dirs.contains(&"META-INF".to_string()));
        assert!(!listing.files.contains(&"META-INF".to_string()));
    }

    #[test]
    fn binary_jar_reports_no_sources_while_sources_jar_does() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let binary = zip_with(
            tmp.path(),
            "demo-1.0.jar",
            &[
                ("com/example/Demo.class", "\u{ca}fe"),
                ("META-INF/MANIFEST.MF", "x"),
            ],
        );
        let sources = zip_with(
            tmp.path(),
            "demo-1.0-sources.jar",
            &[("com/example/Demo.java", "class Demo {}")],
        );
        let exts = exts(&["java"]);
        let binary_listing = list_archive(&binary, "", &exts, 100).expect("binary listing");
        assert!(!binary_listing.has_sources, "二进制 jar 必须标记无源码");
        let sources_listing =
            list_archive(&sources, "com/example", &exts, 100).expect("sources listing");
        assert!(sources_listing.has_sources);
    }

    /// 核心回归：二进制 jar 旁边有 `-sources.jar` 时，浏览**必须**用后者。
    ///
    /// 否则下载完源码后 `has_sources` 仍为 false ⇒ 树里继续显示「无源码」并继续给
    /// 下载按钮（下载 → 仍无源码 → 再下载 的死循环）。
    #[test]
    fn effective_archive_prefers_sibling_sources_jar() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let binary = zip_with(
            tmp.path(),
            "demo-1.0.jar",
            &[("com/example/Demo.class", "\u{ca}fe")],
        );
        // 只有二进制 jar：浏览它自己
        assert_eq!(effective_archive(&binary), binary);

        // 下载来 sibling 源码 jar 后：浏览源码 jar
        let sources = zip_with(
            tmp.path(),
            "demo-1.0-sources.jar",
            &[("com/example/Demo.java", "class Demo {}")],
        );
        assert_eq!(effective_archive(&binary), sources);

        let listing =
            list_archive(&effective_archive(&binary), "", &exts(&["java"]), 100).expect("listing");
        assert!(listing.has_sources, "有 sibling 源码 jar 时必须看到源码");
    }

    fn exts(items: &[&str]) -> Vec<String> {
        items.iter().map(|s| (*s).to_string()).collect()
    }

    /// 归档内**所有**条目都可见：`META-INF/MANIFEST.MF`、`module-info.class`、资源文件
    /// 都要能在树里看到（IDEA 的 jar 视图同样列出全部条目）。
    #[test]
    fn list_children_shows_non_source_entries_inside_jar() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let jar = zip_with(
            tmp.path(),
            "demo-1.0-sources.jar",
            &[
                ("com/example/Demo.java", "class Demo {}"),
                ("META-INF/MANIFEST.MF", "Manifest-Version: 1.0"),
                ("META-INF/maven/pom.properties", "version=1.0"),
                ("com/example/Demo.class", "\u{ca}fe"),
            ],
        );
        let listing = list_archive(&jar, "META-INF", &exts(&["java"]), 100).expect("META-INF");
        // 目录层：`maven` 子目录可见
        assert_eq!(listing.dirs, vec!["META-INF/maven"]);
        // 文件层：`MANIFEST.MF` 这类非源码文件同样列出（不再被扩展名过滤）
        assert_eq!(listing.files, vec!["META-INF/MANIFEST.MF"]);
    }

    #[test]
    fn validate_entry_rejects_traversal_and_accepts_nested() {
        assert!(validate_entry("java.base/java/lang/String.java").is_ok());
        assert!(validate_entry("").is_err());
        assert!(validate_entry("/abs").is_err());
        assert!(validate_entry("../etc/passwd").is_err());
        assert!(validate_entry("a/../b").is_err());
        assert!(validate_entry("a\\b").is_err());
        assert!(validate_entry("a//b").is_err());
        assert!(validate_entry("a\0b").is_err());
    }

    #[test]
    fn list_children_at_root_returns_modules_and_every_root_file() {
        let entries = vec![
            "java.base/java/lang/String.java".to_string(),
            "java.base/java/util/List.java".to_string(),
            "java.sql/java/sql/Connection.java".to_string(),
            "readme.txt".to_string(),
        ];
        let listing = list_children(entries, "", &exts(&["java"]), 100);
        assert_eq!(listing.dirs, vec!["java.base", "java.sql"]);
        // 归档内**所有**条目都可见（不过滤）：`readme.txt` 这类非源码文件同样列出。
        assert_eq!(listing.files, vec!["readme.txt"]);
        // `has_sources` 仍按源码扩展名判定（决定「缺源码 → 下载」）。
        assert!(listing.has_sources);
        assert!(!listing.truncated);
    }

    #[test]
    fn list_children_descends_into_module_and_package() {
        let entries = vec![
            "java.base/java/lang/String.java".to_string(),
            "java.base/java/lang/System.java".to_string(),
            "java.base/java/io/PrintStream.java".to_string(),
            "java.base/module-info.java".to_string(),
        ];
        let listing = list_children(entries.clone(), "java.base", &exts(&["java"]), 100);
        assert_eq!(listing.dirs, vec!["java.base/java"]);
        assert_eq!(listing.files, vec!["java.base/module-info.java"]);

        let listing = list_children(entries, "java.base/java/lang", &exts(&["java"]), 100);
        assert!(listing.dirs.is_empty());
        assert_eq!(
            listing.files,
            vec![
                "java.base/java/lang/String.java",
                "java.base/java/lang/System.java"
            ]
        );
    }

    #[test]
    fn list_children_ignores_entries_outside_prefix() {
        let entries = vec![
            "java.base/java/lang/String.java".to_string(),
            "java.sql/java/sql/Connection.java".to_string(),
        ];
        let listing = list_children(entries, "java.base", &exts(&["java"]), 100);
        assert!(listing
            .files
            .iter()
            .chain(listing.dirs.iter())
            .all(|p| p.starts_with("java.base")));
    }

    #[test]
    fn list_children_caps_and_flags_truncation() {
        let entries: Vec<String> = (0..50).map(|i| format!("java.base/p/C{i}.java")).collect();
        let listing = list_children(entries, "java.base/p", &exts(&["java"]), 5);
        assert!(listing.truncated);
        assert_eq!(listing.files.len(), 5);
    }

    #[test]
    fn read_entry_bytes_returns_none_for_missing_and_bytes_for_present() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let archive = tmp.path().join("demo-sources.jar");
        {
            let file = std::fs::File::create(&archive).unwrap();
            let mut writer = zip::ZipWriter::new(file);
            let opts = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Stored);
            use std::io::Write as _;
            writer.start_file("pkg/A.java", opts).unwrap();
            writer.write_all(b"class A {}\n").unwrap();
            writer.finish().unwrap();
        }
        assert_eq!(
            read_entry_bytes(&archive, "pkg/A.java").expect("read"),
            Some(b"class A {}\n".to_vec())
        );
        assert_eq!(
            read_entry_bytes(&archive, "pkg/Missing.java").expect("missing ok"),
            None
        );
        // 逃逸形态被语法校验拦下（不尝试打开归档）
        assert!(read_entry_bytes(&archive, "../escape.java").is_err());
    }

    #[test]
    fn list_archive_reads_zip_directories() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let archive = tmp.path().join("src.zip");
        {
            let file = std::fs::File::create(&archive).unwrap();
            let mut writer = zip::ZipWriter::new(file);
            let opts = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Stored);
            use std::io::Write as _;
            for name in [
                "java.base/java/lang/String.java",
                "java.base/java/lang/System.java",
                "java.sql/java/sql/Connection.java",
            ] {
                writer.start_file(name, opts).unwrap();
                writer.write_all(b"x").unwrap();
            }
            writer.finish().unwrap();
        }
        let root = list_archive(&archive, "", &exts(&["java"]), 100).expect("root");
        assert_eq!(root.dirs, vec!["java.base", "java.sql"]);

        let module =
            list_archive(&archive, "java.base/java/lang", &exts(&["java"]), 100).expect("module");
        assert_eq!(
            module.files,
            vec![
                "java.base/java/lang/String.java",
                "java.base/java/lang/System.java"
            ]
        );
        // 越界前缀被拒
        assert!(list_archive(&archive, "../etc", &exts(&["java"]), 100).is_err());
    }
}
