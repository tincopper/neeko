//! Prompt 的 CRUD、使用计数与斜杠解析。
//!
//! 只做命令层（红线 6）：参数接收 → 校验 → 取 `State` → 调度 `service` → `map_err`。
//! 业务编排在 [`crate::library::skill::service`]（`commands/prompt_service.rs`）。

use std::sync::Arc;

use tauri::State;

use crate::library::skill::dto::{CreatePromptInput, PromptDtoOut, UpdatePromptInput};
use crate::library::skill::service::{
    delete_prompt_cmd as delete_prompt_cmd_service,
    get_all_prompt_tags_cmd as get_all_prompt_tags_cmd_service, get_prompt as get_prompt_service,
    list_prompts as list_prompts_service, resolve_slash_prompt as resolve_slash_prompt_service,
    save_prompt as save_prompt_service, update_prompt_cmd as update_prompt_cmd_service,
    use_prompt_cmd as use_prompt_cmd_service,
};
use crate::library::LibraryStore;
use crate::AppError;

/// List all prompts.
#[tauri::command]
pub async fn list_prompts(
    store: State<'_, Arc<LibraryStore>>,
) -> Result<Vec<PromptDtoOut>, AppError> {
    list_prompts_service(store.inner().clone()).await
}

/// Get a single prompt by ID.
#[tauri::command]
pub async fn get_prompt(
    id: String,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<PromptDtoOut, AppError> {
    get_prompt_service(id, store.inner().clone()).await
}

/// Create a new prompt.
#[tauri::command]
pub async fn save_prompt(
    input: CreatePromptInput,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<PromptDtoOut, AppError> {
    save_prompt_service(input, store.inner().clone()).await
}

/// Update an existing prompt.
#[tauri::command]
pub async fn update_prompt_cmd(
    id: String,
    input: UpdatePromptInput,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<PromptDtoOut, AppError> {
    update_prompt_cmd_service(id, input, store.inner().clone()).await
}

/// Delete a prompt.
#[tauri::command]
pub async fn delete_prompt_cmd(
    id: String,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<(), AppError> {
    delete_prompt_cmd_service(id, store.inner().clone()).await
}

/// Record prompt usage (increments counter + last_used_at).
#[tauri::command]
pub async fn use_prompt_cmd(
    id: String,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<(), AppError> {
    use_prompt_cmd_service(id, store.inner().clone()).await
}

/// Resolve a slash command to prompt content (project scope overrides global).
#[tauri::command]
pub async fn resolve_slash_prompt(
    slash: String,
    project_id: Option<String>,
    store: State<'_, Arc<LibraryStore>>,
) -> Result<Option<PromptDtoOut>, AppError> {
    resolve_slash_prompt_service(slash, project_id, store.inner().clone()).await
}

/// Get all unique tag names across all prompts.
#[tauri::command]
pub async fn get_all_prompt_tags_cmd(
    store: State<'_, Arc<LibraryStore>>,
) -> Result<Vec<String>, AppError> {
    get_all_prompt_tags_cmd_service(store.inner().clone()).await
}
