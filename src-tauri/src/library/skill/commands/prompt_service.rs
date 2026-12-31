//! Prompt 的 CRUD、使用计数与斜杠解析的服务实现。
//!
//! 命令层只保留参数接收与调度（红线 6）。

use std::sync::Arc;

use crate::common::runtime::run_blocking_result;
use crate::library::skill::dto::{
    prompt_to_dto, CreatePromptInput, PromptDtoOut, UpdatePromptInput,
};
use crate::library::LibraryStore;
use crate::AppError;

use super::input_to_prompt_record;

/// List all prompts.
pub(in crate::library::skill) async fn list_prompts(
    store: Arc<LibraryStore>,
) -> Result<Vec<PromptDtoOut>, AppError> {
    run_blocking_result(move || {
        let prompts = store.get_all_prompts().map_err(AppError::from)?;
        Ok(prompts.into_iter().map(prompt_to_dto).collect())
    })
    .await
}

/// Get a single prompt by ID.
pub(in crate::library::skill) async fn get_prompt(
    id: String,
    store: Arc<LibraryStore>,
) -> Result<PromptDtoOut, AppError> {
    run_blocking_result(move || {
        let prompt = store
            .get_prompt_by_id(&id)
            .map_err(AppError::from)?
            .ok_or_else(|| AppError::NotFound(format!("Prompt not found: {id}")))?;
        Ok(prompt_to_dto(prompt))
    })
    .await
}

/// Create a new prompt.
pub(in crate::library::skill) async fn save_prompt(
    input: CreatePromptInput,
    store: Arc<LibraryStore>,
) -> Result<PromptDtoOut, AppError> {
    run_blocking_result(move || {
        let now = chrono::Utc::now().timestamp_millis();
        let id = uuid::Uuid::new_v4().to_string();
        let record = input_to_prompt_record(id, &input, now);
        store.insert_prompt(&record).map_err(AppError::from)?;
        Ok(prompt_to_dto(record))
    })
    .await
}

/// Update an existing prompt.
pub(in crate::library::skill) async fn update_prompt_cmd(
    id: String,
    input: UpdatePromptInput,
    store: Arc<LibraryStore>,
) -> Result<PromptDtoOut, AppError> {
    run_blocking_result(move || {
        let mut record = store
            .get_prompt_by_id(&id)
            .map_err(AppError::from)?
            .ok_or_else(|| AppError::NotFound(format!("Prompt not found: {id}")))?;
        record.name = input.name;
        record.description = input.description;
        record.content = input.content;
        record.slash = input.slash;
        record.tags = input.tags;
        record.scope = input.scope.unwrap_or(record.scope);
        record.project_id = input.project_id;
        if let Some(kind) = input.kind {
            record.kind = kind;
        }
        record.variables = input
            .variables
            .into_iter()
            .map(|v| crate::library::skill::types::PromptVariableRecord {
                name: v.name,
                description: v.description,
                default: v.default,
                required: v.required,
            })
            .collect();
        if let Some(fav) = input.favorite {
            record.favorite = fav;
        }
        store.update_prompt(&record).map_err(AppError::from)?;
        Ok(prompt_to_dto(record))
    })
    .await
}

/// Delete a prompt.
pub(in crate::library::skill) async fn delete_prompt_cmd(
    id: String,
    store: Arc<LibraryStore>,
) -> Result<(), AppError> {
    run_blocking_result(move || store.delete_prompt(&id).map_err(AppError::from)).await
}

/// Record prompt usage (increments counter + last_used_at).
pub(in crate::library::skill) async fn use_prompt_cmd(
    id: String,
    store: Arc<LibraryStore>,
) -> Result<(), AppError> {
    run_blocking_result(move || store.record_prompt_usage(&id).map_err(AppError::from)).await
}

/// Resolve a slash command to prompt content (project scope overrides global).
pub(in crate::library::skill) async fn resolve_slash_prompt(
    slash: String,
    project_id: Option<String>,
    store: Arc<LibraryStore>,
) -> Result<Option<PromptDtoOut>, AppError> {
    run_blocking_result(move || {
        let prompt = store
            .get_prompt_by_slash(&slash, project_id.as_deref())
            .map_err(AppError::from)?;
        Ok(prompt.map(prompt_to_dto))
    })
    .await
}

/// Get all unique tag names across all prompts.
pub(in crate::library::skill) async fn get_all_prompt_tags_cmd(
    store: Arc<LibraryStore>,
) -> Result<Vec<String>, AppError> {
    run_blocking_result(move || store.get_all_prompt_tags().map_err(AppError::from)).await
}
