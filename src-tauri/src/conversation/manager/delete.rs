//! 会话删除：缓存 → adapter 定位 → 路径防线 → 三态执行。
//!
//! 三态（`Native` / `Storage` / `Unsupported`）的**判据**在 adapter，本模块只执行：
//! `Native` 委派 CLI（[`crate::conversation::adapter`] 声明的 argv），`Storage` 复用
//! `common::file::services::delete_path`（防符号链接逃逸 + Local `spawn_blocking`）。

use crate::conversation::adapter::is_owned_path;
use crate::AppError;

use super::core::ConversationManager;

/// stderr 尾部上限：确认框 / toast 只需能归因的那两句，不是整屏 traceback。
const STDERR_TAIL_BYTES: usize = 400;

/// `Native` 委派：跑 CLI 并**把非零退出当失败**（绝不假装成功）。
///
/// - 走 `core::exec::run`（红线 1/2：shell 选择与进程启动只由执行层决定）；
/// - `ExecError::Io`（二进制不在 PATH / 无法派发）归 `AppError::Io` —— 这是「执行环境
///   问题」而不是「CLI 说删不掉」，用户要做的修复不同；
/// - 非零退出归 `AppError::Agent`，带 stderr 尾部（AC7 可归因）。
async fn run_native_delete(agent_id: &str, argv: &[String]) -> std::result::Result<(), AppError> {
    use crate::common::executor::factory::ExecTarget;
    use crate::common::executor::ExecError;

    let (bin, rest) = argv
        .split_first()
        .ok_or_else(|| AppError::Agent(format!("{agent_id}: empty delete command")))?;
    let args: Vec<&str> = rest.iter().map(String::as_str).collect();

    match crate::core::exec::run(&ExecTarget::Local, bin, &args).await {
        Ok(_stdout) => Ok(()),
        Err(ExecError::CommandFailed { code, stderr, .. }) => {
            let tail = stderr_tail(&stderr, STDERR_TAIL_BYTES);
            if tail.is_empty() {
                Err(AppError::Agent(format!(
                    "{agent_id} delete failed (exit {code})"
                )))
            } else {
                Err(AppError::Agent(format!(
                    "{agent_id} delete failed (exit {code}): {tail}"
                )))
            }
        }
        Err(ExecError::Io(e)) => Err(AppError::Io(format!(
            "{agent_id} delete failed to start `{bin}`: {e}"
        ))),
        Err(e) => Err(AppError::Agent(format!("{agent_id} delete failed: {e}"))),
    }
}

/// stderr 尾部（按**字符边界**截断，避免把 UTF-8 切成半个字符）。
pub(super) fn stderr_tail(raw: &[u8], limit: usize) -> String {
    let text = String::from_utf8_lossy(raw);
    let trimmed = text.trim();
    if trimmed.len() <= limit {
        return trimmed.to_string();
    }
    let mut start = trimmed.len() - limit;
    while start < trimmed.len() && !trimmed.is_char_boundary(start) {
        start += 1;
    }
    format!("…{}", &trimmed[start..])
}

/// `Storage` 删除：逐个目标删（文件 / 目录均由 `path_ops::delete_path` 决定）。
///
/// 为什么复用 `common::file::services::delete_path` 而不是新写 `remove_file` 循环：
/// 它已经做了「最深已存在祖先 canonicalize 必须在根内」（防符号链接逃逸）与
/// Local `spawn_blocking`（红线 3），正是这里要的两件事。
///
/// 缺失的目标按**已删除**处理（幂等）：reasonix 老会话没有 `*.events.jsonl`、
/// grok 目录里缺 `updates.jsonl` 都是常态，报错会让整次删除无谓失败。真实的 IO
/// 错误则立即中止，并在错误里告知哪些已删（部分成功可归因）。
async fn remove_storage_targets(
    root: &std::path::Path,
    targets: &[std::path::PathBuf],
) -> std::result::Result<(), AppError> {
    use crate::common::executor::factory::ExecTarget;

    let root_str = root.to_str().ok_or_else(|| {
        AppError::InvalidInput(format!(
            "session root is not valid UTF-8: {}",
            root.display()
        ))
    })?;

    let mut deleted: Vec<String> = Vec::new();
    for target in targets {
        let rel = target.strip_prefix(root).map_err(|_| {
            AppError::InvalidInput(format!(
                "Refusing to delete {} — outside {}",
                target.display(),
                root.display()
            ))
        })?;
        // 分隔符统一成 `/`：`delete_path` 的穿越检查按 `/` 拆分。
        let rel_str = rel.to_string_lossy().replace('\\', "/");

        match crate::common::file::services::delete_path(&ExecTarget::Local, root_str, &rel_str)
            .await
        {
            Ok(()) => deleted.push(target.display().to_string()),
            Err(AppError::NotFound(_)) => {}
            Err(e) => {
                let already = if deleted.is_empty() {
                    "none".to_string()
                } else {
                    deleted.join(", ")
                };
                return Err(AppError::File(format!(
                    "Failed to delete {}: {e} (already deleted: {already})",
                    target.display()
                )));
            }
        }
    }
    Ok(())
}

impl ConversationManager {
    /// 删除一条会话（R2.1：**只接受会话 id**，存储路径只从后端缓存解析）。
    ///
    /// 为什么返回 `AppError` 而不是 `anyhow::Error`：错误**分类**是跨层契约——
    /// 「id 不存在」与「CLI 删失败」对用户是完全不同的两件事，压成 `Unknown` 就只能
    /// 显示一坨字符串（AC6/AC7）。
    ///
    /// 执行序：先查缓存（永不触盘）→ 定位 adapter → 路径防线 → 按三态执行 →
    /// **成功之后**才动缓存（失败不乐观移除）。
    pub async fn delete(&self, conversation_id: &str) -> std::result::Result<(), AppError> {
        use crate::conversation::adapter::SessionDeleteSupport;

        // 1) id → 缓存 meta。不存在就直接失败：不可信输入根本到不了路径（AC6）。
        let meta = {
            let cache = self
                .cache
                .lock()
                .map_err(|e| AppError::LockPoisoned(format!("Cache lock poisoned: {e}")))?;
            cache.get(conversation_id).cloned()
        }
        .ok_or_else(|| AppError::NotFound(format!("Conversation not found: {conversation_id}")))?;

        // 2) 定位 adapter（与扫描同一注册表 = 同一份存储知识）。
        let adapter = self.adapters.get(&meta.agent_id).ok_or_else(|| {
            AppError::NotFound(format!("No session adapter for agent: {}", meta.agent_id))
        })?;
        let root = adapter.session_root();

        // 3) 防线（R2.4）：缓存被污染也不越界。词法判定先于任何磁盘/进程操作。
        if !is_owned_path(&meta.file_path, &root) {
            return Err(AppError::InvalidInput(format!(
                "Refusing to delete {} — outside the `{}` session root",
                meta.file_path.display(),
                meta.agent_id
            )));
        }

        // 4) 按三态执行。
        match adapter.delete_support() {
            SessionDeleteSupport::Native => {
                let argv = adapter
                    .delete_command(
                        &meta.native_session_id,
                        meta.project_path.as_deref(),
                        &meta.file_path,
                    )
                    .ok_or_else(|| {
                        AppError::Agent(format!(
                            "{} declares native deletion but gave no command",
                            meta.agent_id
                        ))
                    })?;
                run_native_delete(&meta.agent_id, &argv).await?;
                // CLI 刚改了自己的库 / 索引（SQLite、session_index.jsonl）⇒ 丢弃
                // 进程内的解析快照，否则下次扫描可能命中旧快照把已删会话复活。
                crate::conversation::scan_cache::invalidate_path(&meta.file_path);
                crate::conversation::scan_cache::invalidate_bulk_sources();
            }
            SessionDeleteSupport::Storage => {
                let targets = adapter.delete_targets(&meta.file_path, &meta.native_session_id);
                if targets.is_empty() {
                    return Err(AppError::Unsupported(format!(
                        "{} declares storage deletion but gave no targets",
                        meta.agent_id
                    )));
                }
                // 每个目标都要过防线：兄弟文件 / 目录同样可能被缓存污染带歪。
                for target in &targets {
                    if !is_owned_path(target, &root) {
                        return Err(AppError::InvalidInput(format!(
                            "Refusing to delete {} — outside the `{}` session root",
                            target.display(),
                            meta.agent_id
                        )));
                    }
                }
                remove_storage_targets(&root, &targets).await?;
                for target in &targets {
                    crate::conversation::scan_cache::invalidate_path(target);
                }
            }
            SessionDeleteSupport::Unsupported => {
                return Err(AppError::Unsupported(format!(
                    "Agent `{}` has no safe way to delete this conversation",
                    meta.agent_id
                )));
            }
        }

        // 5) 只有成功才动缓存（AC7：失败不乐观移除）。
        {
            let mut cache = self
                .cache
                .lock()
                .map_err(|e| AppError::LockPoisoned(format!("Cache lock poisoned: {e}")))?;
            cache.remove(conversation_id);
        }
        self.drop_transcript_cache(conversation_id);
        Ok(())
    }
}
