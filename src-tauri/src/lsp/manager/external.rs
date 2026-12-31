//! 外部根与归档浏览：门控、列举、源码下载与条目读取。

use crate::AppError;

use super::core::LspManager;

impl LspManager {
    /// 外部根快照（子任务 1）：命中缓存且非 force 直接返回；未命中或 force 时
    /// 在项目目标环境执行插件探针、过滤存在性并写回缓存。
    ///
    /// 未声明探针的语言（或未知 language_id）回空快照，行为与既有语言一致。
    pub async fn external_root_snapshot(
        &self,
        project_path: &str,
        language_id: &str,
        force: bool,
    ) -> Result<crate::lsp::external_roots::ExternalRootSnapshot, AppError> {
        if !force {
            if let Some(cached) = self.external_roots.get(project_path, language_id) {
                return Ok(cached);
            }
        }
        let plugin = self.plugin_manager.resolve_by_language(language_id);
        let has_probes = plugin.as_ref().is_some_and(|p| {
            !p.external_root_probes.is_empty() || !p.external_dependency_entry_probes.is_empty()
        });
        if !has_probes {
            let empty =
                crate::lsp::external_roots::ExternalRootSnapshot::empty(project_path, language_id);
            self.external_roots
                .put(project_path, language_id, empty.clone());
            return Ok(empty);
        }
        // `has_probes` 已保证 `plugin` 为 `Some`（上面的 `is_some_and` 判据）。
        #[allow(clippy::expect_used)]
        let plugin = plugin.expect("has_probes implies a plugin");
        let target = self.require_project_exec_target(project_path)?;
        let snapshot =
            crate::lsp::external_roots::probe_snapshot(&target, project_path, language_id, &plugin)
                .await;
        self.external_roots
            .put(project_path, language_id, snapshot.clone());
        Ok(snapshot)
    }

    /// 列举外部根文件（子任务 3/4）：门控命中后按项目目标环境列文件/目录。
    ///
    /// `root_path` 必须命中该语言快照中 available 的根或依赖条目（精确相等，
    /// 红线 8）；Archive 根不由本方法列举。扩展名过滤来自插件声明（红线 15）。
    pub async fn list_external_root_files(
        &self,
        project_path: &str,
        language_id: &str,
        root_path: &str,
        subpath: Option<&str>,
        max_depth: Option<u32>,
        // 树视图传 false（所有文件可见）；Quick Open 索引传 true（只收源码）。
        filter_extensions: bool,
    ) -> Result<crate::lsp::external_root_list::ExternalRootListing, AppError> {
        let snapshot = self
            .external_root_snapshot(project_path, language_id, false)
            .await?;
        // 一次解析、两处取字段：同一 plugin 查两次会让「语言 → 插件」的解析点
        // 在同一函数里出现两份（改解析规则要改两处，且容易漏改一个分支）。
        let plugin = self.plugin_manager.resolve_by_language(language_id);
        let extensions = plugin
            .as_ref()
            .map(|p| p.extensions.clone())
            .unwrap_or_default();
        // 可浏览归档扩展名（如 Java 的 `.jar`）同样是插件数据（红线 15）。
        let archive_extensions: Vec<String> = plugin
            .as_ref()
            .map(|p| {
                p.archive_file_extensions
                    .iter()
                    .map(|e| (*e).to_string())
                    .collect()
            })
            .unwrap_or_default();
        // 门控：注册根/条目（精确相等）优先；否则若 `root_path` 是**注册根之下的
        // 可浏览归档文件**（扩展名由插件声明），合成为 Archive 根（IDEA 的 jar 库模型）。
        // 两者都不命中 → InvalidInput（红线 8：不放开任意路径）。
        let root = match crate::lsp::external_root_list::authorize_root(&snapshot, root_path) {
            Ok(root) => root.clone(),
            Err(err) => {
                let archive_exts: Vec<&str> =
                    archive_extensions.iter().map(String::as_str).collect();
                let is_archive_file = crate::lsp::external_root_list::looks_like_archive_file(
                    root_path,
                    &archive_exts,
                );
                if !is_archive_file
                    || !crate::lsp::external_root_list::is_within_registered_root(
                        &snapshot, root_path,
                    )
                {
                    return Err(err);
                }
                crate::lsp::external_root_list::archive_file_root(language_id, root_path)
            }
        };
        let target = self.require_project_exec_target(project_path)?;
        let depth =
            max_depth.unwrap_or(crate::lsp::external_root_list::DEFAULT_EXTERNAL_LIST_DEPTH);
        crate::lsp::external_root_list::list_root_files(
            &target,
            &root,
            subpath,
            depth,
            &extensions,
            &archive_extensions,
            filter_extensions,
        )
        .await
    }

    /// 下载一个二进制归档的源码包（IDEA 的 Download Sources）。
    ///
    /// 门控与列举/读取同源：`archive_path` 必须是注册根之下的可浏览归档文件
    /// （`looks_like_archive_file` + `is_within_registered_root`）。「源码在哪」由插件
    /// 声明的 [`crate::lsp::plugin::types::SourceDownloader`] 回答（红线 15），
    /// 通用通道只做 HTTP + 校验 + 落盘。
    pub async fn download_archive_sources(
        &self,
        project_path: &str,
        language_id: &str,
        archive_path: &str,
    ) -> Result<crate::lsp::source_download::SourceDownloadOutcome, AppError> {
        let snapshot = self
            .external_root_snapshot(project_path, language_id, false)
            .await?;
        let plugin = self.plugin_manager.resolve_by_language(language_id);
        let downloader = plugin
            .as_ref()
            .and_then(|p| p.source_downloader)
            .ok_or_else(|| {
                AppError::InvalidInput(format!(
                    "source download is not declared for language {language_id}"
                ))
            })?;
        let archive_exts: Vec<&str> = plugin
            .as_ref()
            .map(|p| p.archive_file_extensions.to_vec())
            .unwrap_or_default();
        let is_archive_file =
            crate::lsp::external_root_list::looks_like_archive_file(archive_path, &archive_exts);
        if !is_archive_file
            || !crate::lsp::external_root_list::is_within_registered_root(&snapshot, archive_path)
        {
            return Err(AppError::InvalidInput(format!(
                "not a downloadable archive inside a registered external root: {archive_path}"
            )));
        }

        let target = self.require_project_exec_target(project_path)?;
        let request = crate::lsp::plugin::types::SourceDownloadRequest {
            binary_archive: std::path::PathBuf::from(archive_path),
            target: target.clone(),
            project_path: project_path.to_string(),
        };
        // 下载是**同步阻塞**（reqwest blocking + 文件 IO）：必须放进 blocking 池（红线 3）。
        let outcome = crate::common::runtime::run_blocking(move || {
            downloader(&request).map_err(AppError::Lsp)
        })
        .await??;
        Ok(crate::lsp::source_download::SourceDownloadOutcome {
            path: outcome.to_string_lossy().into_owned(),
            reused: false,
        })
    }

    /// 读归档根内的一个条目（JDK `src.zip` / 依赖 `-sources.jar` 的源码）。
    ///
    /// 门控与 [`Self::list_external_root_files`] 同源（`root_path` 必须命中该语言快照
    /// 中 available 的归档根）；条目落盘到插件声明的缓存目录后返回真实路径与文本 ——
    /// 落盘是刻意的：缓存布局与跳转/断点共用，因此同一份源码只有一种身份。
    pub async fn read_external_archive_entry(
        &self,
        project_path: &str,
        language_id: &str,
        root_path: &str,
        entry: &str,
    ) -> Result<crate::lsp::external_archive::ArchiveEntryContent, AppError> {
        let snapshot = self
            .external_root_snapshot(project_path, language_id, false)
            .await?;
        // 门控：注册的 Archive 根 —— 或「注册根之下的可浏览归档文件」（Maven 的 `.jar`，
        // 与列举同一条规则）。读取本身就是归档浏览，因此两类都允许。
        let root = match crate::lsp::external_root_list::authorize_root(&snapshot, root_path) {
            Ok(root) if root.kind == crate::lsp::plugin::types::ExternalRootKind::Archive => {
                root.clone()
            }
            Ok(_) => {
                return Err(AppError::InvalidInput(format!(
                    "root is not an archive external root: {root_path}"
                )));
            }
            Err(err) => {
                let is_archive_file = crate::lsp::external_root_list::looks_like_archive_file(
                    root_path,
                    self.plugin_manager
                        .resolve_by_language(language_id)
                        .map(|p| p.archive_file_extensions)
                        .unwrap_or(&[]),
                );
                if !is_archive_file
                    || !crate::lsp::external_root_list::is_within_registered_root(
                        &snapshot, root_path,
                    )
                {
                    return Err(err);
                }
                crate::lsp::external_root_list::archive_file_root(language_id, root_path)
            }
        };
        let plugin = self.plugin_manager.resolve_by_language(language_id);
        let (materializer, cache_subdir) = plugin
            .as_ref()
            .and_then(|p| Some((p.archive_materializer?, p.archive_cache_subdir?)))
            .ok_or_else(|| {
                AppError::InvalidInput(format!(
                    "archive browsing is not declared for language {language_id}"
                ))
            })?;
        let cache_root = crate::lsp::external_archive::cache_root(cache_subdir);
        let target = self.require_project_exec_target(project_path)?;
        crate::lsp::external_archive::read_entry(
            &target,
            &root.path,
            entry,
            materializer,
            cache_root,
            crate::lsp::external_archive::MAX_ARCHIVE_ENTRY_READ_BYTES,
        )
        .await
    }
}
