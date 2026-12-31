//! 标签组同步与卸载的服务实现。
//!
//! 命令层只保留参数接收与调度（红线 6）。
//! 项目内技能部署在 [`super::project_service`]。

use std::sync::Arc;

use crate::common::runtime::run_blocking_result;
use crate::library::LibraryStore;
use crate::{AppError, AppStateWrapper};

use super::{resolve_sync_targets, sync_skills_to_targets};

/// Deploy all skills in a tag group to agent skill directories.
pub(in crate::library::skill) async fn sync_tag_group_cmd(
    tag_group_id: String,
    state: &AppStateWrapper,
) -> Result<(), AppError> {
    let store = state.library_store.clone();
    let targets = resolve_sync_targets(state);
    run_blocking_result(move || {
        let skills = store
            .get_skills_for_tag_group(&tag_group_id)
            .map_err(AppError::from)?;
        let configured_mode = store.get_setting("sync_mode").map_err(AppError::from)?;
        sync_skills_to_targets(&store, &skills, &targets, configured_mode.as_deref());
        Ok(())
    })
    .await
}

/// Remove all deployed skill targets for a tag group.
pub(in crate::library::skill) async fn unsync_tag_group_cmd(
    tag_group_id: String,
    store: Arc<LibraryStore>,
) -> Result<(), AppError> {
    run_blocking_result(move || {
        let skill_ids = store
            .get_skills_for_tag_group(&tag_group_id)
            .map_err(AppError::from)?;
        for skill in &skill_ids {
            let targets = store.get_targets_for_skill(&skill.id).unwrap_or_default();
            for target in &targets {
                let path = std::path::PathBuf::from(&target.target_path);
                let _ = crate::library::skill::sync_engine::remove_target(&path);
                let _ = store.delete_target(&skill.id, &target.tool);
            }
        }
        Ok(())
    })
    .await
}
