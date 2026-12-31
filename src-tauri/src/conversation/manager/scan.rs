//! 会话扫描编排：适配器发现、WalkDir 遍历、逐条落缓存。
//!
//! 本模块只**调度** [`super::core`] 的落库原语（`store_scanned_conversation`）与进度槽
//! （`emit_progress`）；glob 语法在 [`super::glob`]，标题判决在 [`super::core`]。

use std::path::PathBuf;

use anyhow::{Context, Result};
use walkdir::WalkDir;

use crate::conversation::adapter::AgentSessionAdapter;
use crate::conversation::normalize::build_preview_messages;
use crate::conversation::types::{ConversationMeta, ScanReport};

use crate::common::agent::title::TitleSource;

use super::core::{
    progress_project_path, resolve_title_with_source, ConversationManager, ScanProgressEvent,
};
use super::glob::{normalize_file_pattern, pattern_to_regex};

impl ConversationManager {
    /// Scan every registered agent. When `project_roots` is `Some`, adapters that
    /// support scoped discovery only parse sessions for those roots (the project's
    /// main checkout **plus every linked worktree**).
    pub fn scan_all(&self, project_roots: Option<&[PathBuf]>) -> Result<Vec<ScanReport>> {
        self.scan_agents(project_roots, None)
    }

    /// Scan a subset of agents (or all when `only_agent_ids` is `None`).
    ///
    /// Used by the command layer to skip disabled agents without coupling the
    /// manager to `AgentManager`.
    pub fn scan_agents(
        &self,
        project_roots: Option<&[PathBuf]>,
        only_agent_ids: Option<&[String]>,
    ) -> Result<Vec<ScanReport>> {
        use std::thread;

        // Materialize ids so we can share `&self` across scoped threads.
        // If the enabled-agent filter yields no overlap with adapters, fall back
        // to all adapters so History never goes silently empty.
        let agent_ids: Vec<String> = match only_agent_ids {
            Some(ids) => {
                let filtered: Vec<String> = ids
                    .iter()
                    .filter(|id| self.adapters.contains_key(id.as_str()))
                    .cloned()
                    .collect();
                if filtered.is_empty() {
                    self.adapters.keys().cloned().collect()
                } else {
                    filtered
                }
            }
            None => self.adapters.keys().cloned().collect(),
        };

        thread::scope(|scope| {
            let mut handles = Vec::with_capacity(agent_ids.len());
            for agent_id in &agent_ids {
                handles.push(scope.spawn(move || -> Result<ScanReport> {
                    let adapter = self.adapters.get(agent_id).ok_or_else(|| {
                        anyhow::anyhow!(
                            "Adapter missing for agent id that was just listed: {agent_id}"
                        )
                    })?;
                    self.emit_progress(ScanProgressEvent {
                        agent_id: agent_id.clone(),
                        phase: "start".into(),
                        sessions_found: 0,
                        project_path: progress_project_path(project_roots),
                    });
                    match self.scan_agent_inner(agent_id, adapter.as_ref(), project_roots) {
                        Ok(report) => {
                            self.emit_progress(ScanProgressEvent {
                                agent_id: agent_id.clone(),
                                phase: "done".into(),
                                sessions_found: report.sessions_found,
                                project_path: progress_project_path(project_roots),
                            });
                            Ok(report)
                        }
                        Err(e) => {
                            self.emit_progress(ScanProgressEvent {
                                agent_id: agent_id.clone(),
                                phase: "error".into(),
                                sessions_found: 0,
                                project_path: progress_project_path(project_roots),
                            });
                            Err(e)
                        }
                    }
                }));
            }

            let mut reports = Vec::with_capacity(handles.len());
            let mut first_err: Option<anyhow::Error> = None;
            for handle in handles {
                match handle.join() {
                    Ok(Ok(report)) => reports.push(report),
                    Ok(Err(e)) => {
                        if first_err.is_none() {
                            first_err = Some(e);
                        } else {
                            log::error!("scan_all agent error: {e:#}");
                        }
                    }
                    Err(panic_payload) => {
                        let msg = format!("scan_all worker panicked: {panic_payload:?}");
                        log::error!("{msg}");
                        if first_err.is_none() {
                            first_err = Some(anyhow::anyhow!(msg));
                        }
                    }
                }
            }
            if let Some(e) = first_err {
                // Prefer returning partial success when any reports exist so one bad
                // adapter cannot blank the entire history list.
                if reports.is_empty() {
                    return Err(e);
                }
                log::error!("scan_all completed with partial errors: {e:#}");
            }
            // Stable-ish order by agent_id for tests / logs
            reports.sort_by(|a, b| a.agent_id.cmp(&b.agent_id));
            Ok(reports)
        })
    }

    /// 扫描指定 Agent 的会话文件，更新内存缓存
    ///
    /// `project_roots` 是项目的注册根集合（`None` = 全量；`Some(&[])` = 早停）。
    pub fn scan_agent(
        &self,
        agent_id: &str,
        project_roots: Option<&[PathBuf]>,
    ) -> Result<ScanReport> {
        let adapter = self
            .adapters
            .get(agent_id)
            .with_context(|| format!("Adapter not found for agent: {agent_id}"))?;
        self.emit_progress(ScanProgressEvent {
            agent_id: agent_id.to_string(),
            phase: "start".into(),
            sessions_found: 0,
            project_path: progress_project_path(project_roots),
        });
        match self.scan_agent_inner(agent_id, adapter.as_ref(), project_roots) {
            Ok(report) => {
                self.emit_progress(ScanProgressEvent {
                    agent_id: agent_id.to_string(),
                    phase: "done".into(),
                    sessions_found: report.sessions_found,
                    project_path: progress_project_path(project_roots),
                });
                Ok(report)
            }
            Err(e) => {
                self.emit_progress(ScanProgressEvent {
                    agent_id: agent_id.to_string(),
                    phase: "error".into(),
                    sessions_found: 0,
                    project_path: progress_project_path(project_roots),
                });
                Err(e)
            }
        }
    }

    fn scan_agent_inner(
        &self,
        agent_id: &str,
        adapter: &dyn AgentSessionAdapter,
        project_roots: Option<&[PathBuf]>,
    ) -> Result<ScanReport> {
        // 优先使用批量解析（如 SQLite 单文件多会话适配器）
        if let Some(bulk) = adapter.parse_all_metas_for_project(project_roots) {
            let metas = bulk?;
            let mut sessions_found: u32 = 0;
            let errors: Vec<String> = Vec::new();

            for (meta, synthetic_path) in metas {
                let (conversation, admitted) =
                    build_conversation_meta(agent_id, adapter, meta, synthetic_path);
                self.store_scanned_conversation(conversation, admitted)?;
                sessions_found += 1;
            }

            return Ok(Self::scan_report(
                agent_id,
                &adapter.session_root(),
                sessions_found,
                errors,
            ));
        }

        // 默认逐文件扫描（可被 discovery_roots 收窄到项目目录）
        let session_root = adapter.session_root();
        let walk_roots: Vec<PathBuf> = match adapter.discovery_roots(project_roots) {
            // Adapter opted into scoped discovery for this project.
            Some(roots) if roots.is_empty() => {
                // 单元级扫描：该项目下没有该 agent 的编码目录（正常形态，不是缺陷）。
                return Ok(Self::scan_report(agent_id, &session_root, 0, Vec::new()));
            }
            Some(roots) => roots,
            // Unscoped / unsupported: full session_root walk.
            None => {
                if !session_root.exists() {
                    // **报错级别的事实**：路径声明过期 / CLI 未安装。此前这里安静返回 0 条，
                    // 于是「adapter 指向一个从未存在的目录」可以永久存活（qoder 半年）。
                    return Ok(Self::scan_report(
                        agent_id,
                        &session_root,
                        0,
                        vec![format!(
                            "scan root does not exist for {agent_id}: {}",
                            session_root.display()
                        )],
                    ));
                }
                vec![session_root.clone()]
            }
        };

        // Basename-only patterns (no `/`, no leading `**/`) match nested paths by default.
        let effective_pattern = normalize_file_pattern(adapter.file_pattern());
        let pattern_regex = pattern_to_regex(&effective_pattern);

        let mut sessions_found: u32 = 0;
        let mut errors: Vec<String> = Vec::new();
        let mut files_seen: u32 = 0;
        let mut pattern_hits: u32 = 0;

        for walk_root in &walk_roots {
            if !walk_root.exists() {
                continue;
            }
            for entry in WalkDir::new(walk_root)
                .min_depth(1)
                .into_iter()
                .filter_map(|e| e.ok())
            {
                let path = entry.path();
                if !path.is_file() {
                    continue;
                }
                files_seen = files_seen.saturating_add(1);

                // 使用相对于 session_root 的路径匹配 pattern（scoped roots 仍相对完整 root）
                let rel_path = match path.strip_prefix(&session_root) {
                    Ok(rp) => rp,
                    Err(_) => {
                        // Fallback: relative to the walk root when outside session_root
                        // (test adapters that inject a temp root as discovery root).
                        match path.strip_prefix(walk_root) {
                            Ok(rp) => rp,
                            Err(_) => continue,
                        }
                    }
                };
                // Windows 上 rel_path 用 `\` 分隔,而 glob pattern 约定 `/` 分隔;
                // 统一转成 `/` 后再匹配,否则 `**/sessions/*.jsonl` 在 Windows 上永远命中不了。
                let rel_str = rel_path.to_string_lossy().replace('\\', "/");

                if !pattern_regex.is_match(&rel_str) {
                    continue;
                }
                pattern_hits = pattern_hits.saturating_add(1);

                // Fingerprint reuse: skip re-parsing unchanged session files.
                let path_buf = path.to_path_buf();
                let signature = crate::conversation::scan_cache::source_signature(path);
                let cached_meta = signature.and_then(|sig| {
                    crate::conversation::scan_cache::get_cached_file_meta(path, &sig)
                });

                let parse_result = if let Some(meta) = cached_meta {
                    Ok(meta)
                } else {
                    adapter.parse_meta(path).inspect(|meta| {
                        if let Some(sig) = signature {
                            crate::conversation::scan_cache::put_cached_file_meta(
                                path_buf.clone(),
                                sig,
                                meta.clone(),
                            );
                        }
                    })
                };

                match parse_result {
                    Ok(meta) => {
                        let (conversation, admitted) =
                            build_conversation_meta(agent_id, adapter, meta, path_buf);
                        self.store_scanned_conversation(conversation, admitted)?;
                        sessions_found += 1;
                    }
                    Err(e) => {
                        // Intentional main-session / noise filters use `bail!("skip: ...")`.
                        // Do not flood ScanReport.errors with expected noise.
                        if is_intentional_skip(&e) {
                            log::debug!("scan skip {}: {e}", path.display());
                        } else {
                            errors.push(format!("Failed to parse {}: {e}", path.display()));
                        }
                    }
                }
            }
        }

        if sessions_found == 0 && files_seen > 0 {
            let msg = format!(
                "scan found 0 sessions for {agent_id} under {} (files_seen={files_seen}, pattern_hits={pattern_hits}, pattern={effective_pattern}, roots={})",
                session_root.display(),
                walk_roots.len()
            );
            log::warn!("{msg}");
            errors.push(msg);
        }

        Ok(Self::scan_report(
            agent_id,
            &session_root,
            sessions_found,
            errors,
        ))
    }

    /// 扫描报告（统一构造点：五个返回分支都必须带上「转录根 + 是否存在」）。
    ///
    /// 为什么把根塞进每一条报告：`sessions_found == 0` 有两种完全不同的含义 ——
    /// 「用户没用过」与「我们读错了地方」。没有根就无法区分，而后者正是 qoder 丢失
    /// 全部历史时的形态（`~/.qodercli/projects` 不存在，安静地返回 0 条）。
    fn scan_report(
        agent_id: &str,
        session_root: &std::path::Path,
        sessions_found: u32,
        errors: Vec<String>,
    ) -> ScanReport {
        let root_exists = session_root.exists();
        if !root_exists {
            log::warn!(
                "[conversation] {agent_id}: transcript root does not exist: {}",
                session_root.display()
            );
        }
        ScanReport {
            agent_id: agent_id.to_string(),
            sessions_found,
            errors,
            transcript_root: session_root.display().to_string(),
            root_exists,
        }
    }
}

/// Build a cache entry from adapter-parsed meta (shared by bulk + WalkDir paths).
pub(super) fn build_conversation_meta(
    agent_id: &str,
    adapter: &dyn AgentSessionAdapter,
    meta: crate::conversation::adapter::ParsedMeta,
    file_path: std::path::PathBuf,
) -> (ConversationMeta, Option<TitleSource>) {
    // 先算标题（借用候选），再搬走字段：`title_candidates()` 要借 `meta`。
    let (resolved_title, admitted_source) =
        resolve_title_with_source(&meta.title_candidates(), agent_id, &meta.native_session_id);
    let native_session_id = meta.native_session_id;
    let id = format!("{agent_id}:{native_session_id}");
    let resolved_preview = build_preview_messages(&meta.recent_messages);
    let supports_resume = adapter
        .resume_command_for_file(
            &native_session_id,
            meta.project_path.as_deref().unwrap_or(""),
            &file_path,
        )
        .is_some();

    let conversation = ConversationMeta {
        id,
        native_session_id,
        agent_id: agent_id.to_string(),
        title: resolved_title,
        model: meta.model,
        started_at: meta.started_at,
        updated_at: meta.updated_at,
        message_count: meta.message_count,
        preview: resolved_preview,
        file_path,
        project_path: meta.project_path,
        user_title: None,
        tags: Vec::new(),
        supports_resume,
        delete_support: adapter.delete_support(),
        // 标记由**命令层**求交后填（`mark_team_member_sessions`）；扫描期不知道归属。
        team_member: false,
    };
    (conversation, admitted_source)
}

/// Adapters signal intentional noise filters with `bail!("skip: ...")`.
fn is_intentional_skip(err: &anyhow::Error) -> bool {
    err.to_string().starts_with("skip:")
}
