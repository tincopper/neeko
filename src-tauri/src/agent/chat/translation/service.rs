//! 无会话翻译编排：在途 run 表 + 两种执行路径（headless profile / 临时会话回退）。

use std::collections::HashMap;
use std::future::Future;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{LazyLock, Mutex};

use tauri::State;
use tokio::sync::oneshot;

use crate::agent::chat::adapter::adapter_for;
use crate::agent::chat::commands::{env_label, project_name, resolve_agent_config};
use crate::common::agent::chat_launch::ChatTransport;
use crate::common::git::WorkspaceSession;
use crate::AppError;
use crate::AppStateWrapper;

use super::process_once;
use super::profile::profile_for_command_or_id;
use super::session_once;
use super::types::{
    build_translation_context, new_translation_session_id, TranslationRequest, TURN_TIMEOUT,
};

/// 在途翻译 run 表：`run_id → (单调 token, 取消通知 sender)`。
///
/// 只用同步 `std::sync::Mutex` 做微秒级的插入 / 摘除，**绝不跨 `.await` 持锁**。
/// 每个注册带单调 token：取消后同 `run_id` 可以立刻被新 run 复用，旧 run 的收尾
/// 只能删掉自己那一代条目，不能误删新 run 的 sender。
struct RunEntry {
    token: u64,
    cancel_tx: oneshot::Sender<()>,
}

static RUNS: LazyLock<Mutex<HashMap<String, RunEntry>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
static NEXT_RUN_TOKEN: AtomicU64 = AtomicU64::new(1);

/// 注册一个在途 run，返回取消接收端与本次注册 token；重复 `run_id` 拒绝（防串台）。
fn register_run(run_id: &str) -> Result<(oneshot::Receiver<()>, u64), AppError> {
    let id = run_id.trim();
    if id.is_empty() {
        return Err(AppError::InvalidInput(
            "translation run id must not be empty".into(),
        ));
    }
    let (tx, rx) = oneshot::channel::<()>();
    let token = NEXT_RUN_TOKEN.fetch_add(1, Ordering::Relaxed);
    let mut runs = RUNS
        .lock()
        .map_err(|e| AppError::LockPoisoned(e.to_string()))?;
    if runs.contains_key(id) {
        return Err(AppError::InvalidInput(format!(
            "translation run '{id}' is already in flight"
        )));
    }
    runs.insert(
        id.to_string(),
        RunEntry {
            token,
            cancel_tx: tx,
        },
    );
    Ok((rx, token))
}

/// 只删除**自己那一代**的注册：若同 id 已被新 run 复用，旧 run 收尾不得动它。
fn finish_run(run_id: &str, token: u64) {
    if let Ok(mut runs) = RUNS.lock() {
        let id = run_id.trim();
        if runs.get(id).is_some_and(|entry| entry.token == token) {
            runs.remove(id);
        }
    }
}

/// 取消一个在途 run（幂等：未知 id 也返回 Ok）。
pub(crate) fn cancel_translation_run(run_id: &str) -> Result<(), AppError> {
    let entry = RUNS
        .lock()
        .map_err(|e| AppError::LockPoisoned(e.to_string()))?
        .remove(run_id.trim());
    if let Some(entry) = entry {
        let _ = entry.cancel_tx.send(());
    }
    Ok(())
}

/// 编排一次无会话翻译：解析 agent / 执行环境 → 选执行路径。
async fn run_translation_inner(
    req: TranslationRequest,
    state: &AppStateWrapper,
    cancel_rx: oneshot::Receiver<()>,
) -> Result<String, AppError> {
    let agent = resolve_agent_config(state, &req.agent_id)?;
    let workspace = WorkspaceSession::main(req.project_id.clone());
    let project_name = project_name(state, &req.project_id)?;
    let (environment, target, repo) = state.resolve_workspace_target_with_env(&workspace).await?;
    let cwd = repo.root().to_owned();
    let env = env_label(&environment);

    if let Some(profile) = profile_for_command_or_id(&agent.command, &agent.id) {
        return process_once::run_headless_turn(
            &target,
            &cwd,
            &agent,
            profile,
            req.model_id.as_deref(),
            &req.prompt,
            cancel_rx,
            TURN_TIMEOUT,
        )
        .await;
    }

    let Some(launch) = agent.chat.as_ref() else {
        return Err(AppError::Unsupported(format!(
            "agent '{}' does not support sessionless translation",
            agent.id
        )));
    };
    if agent.chat_enabled == Some(false) {
        return Err(AppError::Unsupported(format!(
            "agent '{}' chat is disabled by the user",
            agent.id
        )));
    }

    let adapter = adapter_for(&agent)?;
    let session_id = new_translation_session_id(&req.project_id);
    let context =
        build_translation_context(&req, workspace, &cwd, &project_name, &env, &session_id);
    let cleanup: Option<&dyn session_once::NativeSessionCleanup> =
        if launch.transport() == ChatTransport::Serve {
            Some(&session_once::SERVE_SESSION_CLEANUP)
        } else {
            None
        };
    session_once::run_ephemeral_session_turn(
        adapter.as_ref(),
        &context,
        cancel_rx,
        TURN_TIMEOUT,
        cleanup,
    )
    .await
}

/// 在途注册 + 收尾的编排（runner 接缝：测试可注入等待 `cancel_rx` 的假执行体）。
pub(crate) async fn run_with_registered_run<F, Fut>(
    run_id: &str,
    runner: F,
) -> Result<String, AppError>
where
    F: FnOnce(oneshot::Receiver<()>) -> Fut,
    Fut: Future<Output = Result<String, AppError>>,
{
    let (cancel_rx, token) = register_run(run_id)?;
    let result = runner(cancel_rx).await;
    finish_run(run_id, token);
    result
}

/// 运行一次无会话翻译 turn，返回最终文本。
pub(crate) async fn run_translation(
    req: TranslationRequest,
    run_id: &str,
    state: &AppStateWrapper,
) -> Result<String, AppError> {
    log::info!(
        "[translation_run_once] Starting: run_id={}, agent_id={}, project_id={}, model_id={:?}",
        run_id,
        req.agent_id,
        req.project_id,
        req.model_id
    );
    run_with_registered_run(run_id, |cancel_rx| {
        run_translation_inner(req, state, cancel_rx)
    })
    .await
}

/// 一次性翻译命令（薄命令：参数校验 + 调度 service，红线 6）。
#[tauri::command]
pub async fn translation_run_once(
    req: TranslationRequest,
    run_id: String,
    state: State<'_, AppStateWrapper>,
) -> Result<String, AppError> {
    run_translation(req, &run_id, &state).await
}

/// 取消一个在途翻译 run（幂等）。
#[tauri::command]
pub async fn translation_cancel(
    run_id: String,
    _state: State<'_, AppStateWrapper>,
) -> Result<(), AppError> {
    cancel_translation_run(&run_id)
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;

    #[tokio::test]
    async fn register_rejects_duplicate_and_empty_run_ids() {
        assert!(register_run("").is_err());
        let (rx, token) = register_run("test-dup-run").expect("first register ok");
        assert!(
            register_run("test-dup-run").is_err(),
            "duplicate run id must be rejected"
        );
        finish_run("test-dup-run", token);
        drop(rx);
    }

    #[tokio::test]
    async fn cancel_fires_sender_and_is_idempotent_for_unknown_ids() {
        let (rx, _token) = register_run("test-cancel-run").expect("register");
        cancel_translation_run("test-cancel-run").expect("cancel ok");
        tokio::time::timeout(Duration::from_secs(1), rx)
            .await
            .expect("cancel receiver must settle")
            .expect("sender must send");
        // 未知 / 重复 cancel 幂等成功
        cancel_translation_run("test-cancel-run").expect("repeat cancel ok");
        cancel_translation_run("definitely-unknown-run").expect("unknown cancel ok");
        // 取消后同一 runId 可重新注册
        let (again, token) = register_run("test-cancel-run").expect("re-register after cancel");
        finish_run("test-cancel-run", token);
        drop(again);
    }

    #[tokio::test]
    async fn finish_run_releases_id_for_reuse() {
        let (_rx, token) = register_run("test-finish-run").expect("register");
        finish_run("test-finish-run", token);
        let (_again, token2) = register_run("test-finish-run").expect("reusable after finish");
        finish_run("test-finish-run", token2);
    }

    /// 取消后立刻用同 `runId` 重开新 run：旧 run 收尾不得把新 run 的 sender 抹掉。
    #[tokio::test]
    async fn stale_finish_does_not_remove_a_reused_run_id() {
        let (old_rx, old_token) = register_run("test-reused-run").expect("old register");
        cancel_translation_run("test-reused-run").expect("cancel old");
        tokio::time::timeout(Duration::from_secs(1), old_rx)
            .await
            .expect("old cancel settles")
            .expect("old sender sends");

        let (new_rx, new_token) = register_run("test-reused-run").expect("new register");
        assert_ne!(old_token, new_token, "每一代注册都必须有单调 token");

        // 旧 run 的收尾（带着旧 token）迟到：不得影响新 run 的条目
        finish_run("test-reused-run", old_token);
        cancel_translation_run("test-reused-run").expect("cancel new");
        tokio::time::timeout(Duration::from_secs(1), new_rx)
            .await
            .expect("new run must still be cancellable")
            .expect("new sender must send");
        finish_run("test-reused-run", new_token);
    }

    /// run_translation 级别（注入 runner 接缝）：cancel 让在途 run 有界结束、runId
    /// 移出在途表、同 id / 同 agent 随后可启动新 run。
    #[tokio::test]
    async fn cancel_ends_registered_run_and_releases_run_id_for_next_agent_run() {
        const ID: &str = "test-orchestrated-run";
        let first = tokio::spawn(async move {
            run_with_registered_run(ID, |cancel_rx| async move {
                cancel_rx
                    .await
                    .map_err(|_| AppError::Agent("cancel channel dropped".into()))?;
                Err(AppError::InvalidInput("翻译已取消".into()))
            })
            .await
        });
        // 等注册进入在途表（register 在 runner 之前同步执行）
        for _ in 0..1000 {
            if RUNS.lock().unwrap().contains_key(ID) {
                break;
            }
            tokio::task::yield_now().await;
        }
        assert!(RUNS.lock().unwrap().contains_key(ID), "run 必须在途");

        cancel_translation_run(ID).expect("cancel ok");
        let result = tokio::time::timeout(Duration::from_secs(1), first)
            .await
            .expect("cancel must settle the run in bounded time")
            .expect("join ok");
        assert!(matches!(result, Err(AppError::InvalidInput(_))));
        assert!(
            !RUNS.lock().unwrap().contains_key(ID),
            "收尾后 runId 必须移出在途表"
        );

        // 同 agent / 同 runId 可再次启动并正常收尾
        let second = tokio::spawn(run_with_registered_run(ID, |cancel_rx| async move {
            cancel_rx.await.ok();
            Ok("next-run-ok".to_string())
        }));
        for _ in 0..1000 {
            if RUNS.lock().unwrap().contains_key(ID) {
                break;
            }
            tokio::task::yield_now().await;
        }
        assert!(RUNS.lock().unwrap().contains_key(ID), "新 run 必须已注册");
        cancel_translation_run(ID).expect("cancel second ok");
        let out = tokio::time::timeout(Duration::from_secs(1), second)
            .await
            .expect("second run bounded")
            .expect("second join ok")
            .expect("second run ok");
        assert_eq!(out, "next-run-ok");
        assert!(!RUNS.lock().unwrap().contains_key(ID));
    }
}
