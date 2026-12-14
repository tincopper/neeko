//! 文件 / 目录改名的跨域编排：文件系统改名 + DAP 断点路径迁移。
//!
//! # 为什么它必须在组合根
//!
//! 「这次改名影响了谁」跨两个互不相识的域：
//!
//! - 文件系统（`common::file::services`）只知道搬目录项；
//! - 断点（`dap::breakpoints`）只知道自己的 file key 表。
//!
//! 让 `common::file` 认识 `dap`（或反过来）会造出跨域私有实现依赖。组合根同时认得
//! 两边，于是「文件改名」在这里是**一次**动作而不是两条命令 —— 前端只发一次 IPC
//! （`rename_path`），不存在「文件搬了、断点还在旧地址」的中间态可见窗口。
//!
//! 与 [`crate::app::unit_rename`] / [`crate::app::session_lifecycle`] 同一条判据：
//! 本目录只写「按什么顺序调用谁」与「失败策略」，「怎么改名」「怎么迁移断点」仍各自
//! 留在拥有那份事实的域里（[`rename_path`] / [`DapManager::migrate_breakpoint_paths`]）。
//!
//! # 顺序与失败策略
//!
//! | 步骤 | 谁做 | 失败 |
//! |------|------|------|
//! | ① 校验 + 目录探测（新相对路径 / 是否递归） | `path_ops::plan_rename` | **上抛**（什么都不改） |
//! | ② 断点**预检**（装载磁盘断点） | `DapManager::preflight_breakpoint_migration` | **上抛**（改盘前暴露） |
//! | ③ 文件系统改名（目标存在 → `Conflict`，不覆盖） | `path_ops::rename_path` | **上抛**（什么都不改） |
//! | ④ 断点路径迁移（内存 → 磁盘 → 活动会话） | `DapManager::migrate_breakpoint_paths` | 只 `warn` |
//!
//! ② 必须在 ③ 之前：迁移建在内存上，未装载就迁移会把磁盘上的旧 key 覆盖成空
//! （= 断点丢失），而那时文件已经搬走了，回滚无从谈起。
//!
//! ④ 失败只降级成日志而**不能**回滚 ③：文件已经在新地址，此时返回 `Err` 会让前端把
//! tab / 断点留在旧路径 —— 那正是本任务要消灭的「tab 指向不存在的文件」。迁移的落盘与
//! 下发失败本身已由 DAP 的「内存是用户意图、落盘 warn」契约隔离。
//!
//! [`rename_path`]: crate::common::file::services::rename_path
//! [`DapManager::migrate_breakpoint_paths`]: crate::dap::DapManager::migrate_breakpoint_paths
use serde::Serialize;

use crate::app_state::AppStateWrapper;
use crate::common::error::AppError;
use crate::common::file::services::{plan_rename, rename_path};
use crate::common::git::WorkspaceSession;
use crate::dap::{breakpoint_key, BreakpointPathMigration};

/// 一次成功 Rename 的**结果**（前端据此迁移 tab 资源地址、断点 projection 重新读取）。
///
/// 路径是**工作区相对**形态（与请求的 `path` 同字母表）：前端需要的是
/// `FileRenamePlan { root, oldPath, newPath, recursive }`，绝对路径由它按既有
/// FileRef 规则拼 —— 后端不替它铸造前端身份（红线 12）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RenameOutcome {
    /// 改名前的工作区相对路径。
    pub old_path: String,
    /// 改名后的工作区相对路径（同目录，新名字）。
    pub new_path: String,
    /// 源是否为目录（目录改名会带走全部后代）。
    pub was_dir: bool,
    /// 随改名迁移的断点行数（`0` = 该路径没有断点）。
    pub breakpoints_migrated: usize,
}

/// 文件 / 目录改名：文件系统搬目录项 + 断点路径迁移，一次 IPC 完成。
///
/// 普通 Rename **不覆盖目标**（VS Code 语义）：目标已存在时 [`rename_path`] 返回
/// `AppError::Conflict`，原路径、断点、已打开文件全部保持原状。
///
/// [`rename_path`]: crate::common::file::services::rename_path
pub async fn rename_with_breakpoints(
    state: &AppStateWrapper,
    workspace: &WorkspaceSession,
    path: &str,
    new_name: &str,
) -> Result<RenameOutcome, AppError> {
    let (target, ws) = state.resolve_workspace_target(workspace).await?;
    let root = ws.root();
    let project_id = &workspace.project_id;

    // ① 校验 + 目录探测。新相对路径的规则只在 file 域实现，这里不复制一份。
    let plan = plan_rename(&target, root, path, new_name).await?;

    // ② 断点预检：必须在改盘之前完成装载（见模块头「顺序与失败策略」）。
    state
        .dap_manager
        .preflight_breakpoint_migration(state, project_id)
        .await?;

    // ③ 文件系统改名。目标存在 → Conflict，前端因此可以安全地不迁移任何资源。
    rename_path(&target, root, path, new_name).await?;

    // ④ 断点跟着搬。key 的字母表由 DAP 域铸造（与前端 `absFilePath` 同形）。
    let breakpoints = BreakpointPathMigration {
        old_path: breakpoint_key(root, path),
        new_path: breakpoint_key(root, &plan.new_relative_path),
        recursive: plan.was_dir,
    };
    let breakpoints_migrated = match state
        .dap_manager
        .migrate_breakpoint_paths(state, project_id, &breakpoints)
        .await
    {
        Ok(migrated) => migrated,
        Err(err) => {
            // 文件已搬走：返回 Err 会让前端把 tab / 断点留在旧路径（比断点未迁移更糟）。
            // 降级成日志，前端仍按成功迁移 tab。
            log::warn!(
                "[file_rename] migrating breakpoints of {} after rename failed: {err}",
                breakpoints.old_path
            );
            0
        }
    };

    log::info!(
        "[file_rename] renamed {}{} -> {} (breakpoints: {breakpoints_migrated})",
        if plan.was_dir { "directory " } else { "" },
        path,
        plan.new_relative_path,
    );

    Ok(RenameOutcome {
        old_path: path.to_string(),
        new_path: plan.new_relative_path,
        was_dir: plan.was_dir,
        breakpoints_migrated,
    })
}

#[cfg(test)]
mod tests {
    //! 编排测试用真实文件系统 + 真实断点仓储（`plain_project_state` 把 `~/.neeko`
    //! 与项目根都落在 tempdir 里）。断言只打「文件搬没搬」与「断点 key 在哪」——
    //! 这两件事正是本编排存在的理由。
    use super::*;
    use crate::common::testing::plain_project_state;
    use crate::dap::types::BreakpointLine;

    fn line(line: u32, enabled: bool) -> BreakpointLine {
        BreakpointLine { line, enabled }
    }

    /// 解析出的单元根（canonical）——断点 key 的前缀必须用它，不能拿 `tmp.path()`
    /// 直接拼（macOS 的 tempdir 经 `/var` 符号链接，canonical 形态不同）。
    async fn unit_root(state: &AppStateWrapper, project_id: &str) -> String {
        let (_, ws) = state
            .resolve_workspace_target(&WorkspaceSession::main(project_id))
            .await
            .expect("resolve workspace");
        ws.root().to_string()
    }

    async fn breakpoints_at(state: &AppStateWrapper, project_id: &str) -> Vec<(String, u32, bool)> {
        state
            .dap_manager
            .get_breakpoints(state, project_id)
            .await
            .expect("get breakpoints")
            .into_iter()
            .map(|b| (b.file_path, b.line, b.enabled))
            .collect()
    }

    #[tokio::test]
    async fn rename_migrates_breakpoints_to_the_new_path() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let (state, project_id) = plain_project_state(&tmp);
        let root = unit_root(&state, &project_id).await;
        let project_dir = std::path::Path::new(&root);
        std::fs::write(project_dir.join("a.ts"), "const a = 1;\n").expect("write a.ts");

        let old_key = breakpoint_key(&root, "a.ts");
        state
            .dap_manager
            .set_breakpoints(&state, &project_id, &old_key, vec![line(1, true)])
            .await
            .expect("seed breakpoints");

        let outcome =
            rename_with_breakpoints(&state, &WorkspaceSession::main(&project_id), "a.ts", "b.ts")
                .await
                .expect("rename");

        assert_eq!(outcome.old_path, "a.ts");
        assert_eq!(outcome.new_path, "b.ts");
        assert!(!outcome.was_dir);
        assert_eq!(outcome.breakpoints_migrated, 1);
        assert!(!project_dir.join("a.ts").exists());
        assert!(project_dir.join("b.ts").exists());
        assert_eq!(
            breakpoints_at(&state, &project_id).await,
            vec![(breakpoint_key(&root, "b.ts"), 1, true)],
            "断点必须跟着文件搬到新路径（旧路径不留同一组断点）"
        );
    }

    #[tokio::test]
    async fn rename_directory_migrates_descendant_breakpoints() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let (state, project_id) = plain_project_state(&tmp);
        let root = unit_root(&state, &project_id).await;
        let project_dir = std::path::Path::new(&root);
        std::fs::create_dir_all(project_dir.join("pkg/deep")).expect("mkdir");
        std::fs::write(project_dir.join("pkg/a.ts"), "a\n").expect("write");
        std::fs::write(project_dir.join("pkg/deep/b.ts"), "b\n").expect("write");
        std::fs::write(project_dir.join("outside.ts"), "c\n").expect("write");

        for (rel, line_no) in [("pkg/a.ts", 1), ("pkg/deep/b.ts", 2), ("outside.ts", 3)] {
            state
                .dap_manager
                .set_breakpoints(
                    &state,
                    &project_id,
                    &breakpoint_key(&root, rel),
                    vec![line(line_no, true)],
                )
                .await
                .expect("seed");
        }

        let outcome =
            rename_with_breakpoints(&state, &WorkspaceSession::main(&project_id), "pkg", "pkg2")
                .await
                .expect("rename");

        assert!(outcome.was_dir);
        assert_eq!(outcome.breakpoints_migrated, 2, "只迁目录下的两个文件");
        assert!(project_dir.join("pkg2/deep/b.ts").exists());
        assert_eq!(
            breakpoints_at(&state, &project_id).await,
            vec![
                (breakpoint_key(&root, "outside.ts"), 3, true),
                (breakpoint_key(&root, "pkg2/a.ts"), 1, true),
                (breakpoint_key(&root, "pkg2/deep/b.ts"), 2, true),
            ],
            "目录外的断点不受影响，目录内断点整体改指新目录"
        );
    }

    /// 目标已存在 → `Conflict`，**且什么都没变**（文件 / 断点 / 目录）。
    #[tokio::test]
    async fn rename_conflict_leaves_files_and_breakpoints_untouched() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let (state, project_id) = plain_project_state(&tmp);
        let root = unit_root(&state, &project_id).await;
        let project_dir = std::path::Path::new(&root);
        std::fs::write(project_dir.join("a.ts"), "source\n").expect("write a.ts");
        std::fs::write(project_dir.join("b.ts"), "target\n").expect("write b.ts");

        let old_key = breakpoint_key(&root, "a.ts");
        state
            .dap_manager
            .set_breakpoints(&state, &project_id, &old_key, vec![line(1, true)])
            .await
            .expect("seed breakpoints");
        let before = breakpoints_at(&state, &project_id).await;

        let err =
            rename_with_breakpoints(&state, &WorkspaceSession::main(&project_id), "a.ts", "b.ts")
                .await
                .expect_err("target exists must conflict");

        assert!(matches!(err, AppError::Conflict(_)), "got {err:?}");
        assert_eq!(
            std::fs::read_to_string(project_dir.join("a.ts")).expect("read a.ts"),
            "source\n"
        );
        assert_eq!(
            std::fs::read_to_string(project_dir.join("b.ts")).expect("read b.ts"),
            "target\n"
        );
        assert_eq!(
            breakpoints_at(&state, &project_id).await,
            before,
            "冲突时断点必须保持旧路径"
        );
    }

    #[tokio::test]
    async fn rename_without_breakpoints_reports_zero() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let (state, project_id) = plain_project_state(&tmp);
        let root = unit_root(&state, &project_id).await;
        let project_dir = std::path::Path::new(&root);
        std::fs::write(project_dir.join("a.ts"), "a\n").expect("write");

        let outcome =
            rename_with_breakpoints(&state, &WorkspaceSession::main(&project_id), "a.ts", "b.ts")
                .await
                .expect("rename");

        assert_eq!(outcome.breakpoints_migrated, 0);
        assert!(project_dir.join("b.ts").exists());
        assert!(breakpoints_at(&state, &project_id).await.is_empty());
    }

    /// **预检必须在改盘之前**：`breakpoints.json` 坏掉时改名必须整体失败，
    /// 文件不得已经搬走（否则断点无从迁移，而用户看到的是「改名成功」）。
    ///
    /// 变异验证：把 `preflight_breakpoint_migration` 调用删掉 ⇒ 装载推迟到改盘之后
    /// 且错误被降级成 warn ⇒ 文件被搬走、`is_ok`，本用例红。
    #[tokio::test]
    async fn corrupt_breakpoints_file_aborts_rename_before_touching_the_filesystem() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let (state, project_id) = plain_project_state(&tmp);
        let root = unit_root(&state, &project_id).await;
        let project_dir = std::path::Path::new(&root);
        std::fs::write(project_dir.join("a.ts"), "a\n").expect("write");
        let neeko_dir = project_dir.join(".neeko");
        std::fs::create_dir_all(&neeko_dir).expect("mkdir");
        std::fs::write(neeko_dir.join("breakpoints.json"), "{ not json").expect("write");

        let err =
            rename_with_breakpoints(&state, &WorkspaceSession::main(&project_id), "a.ts", "b.ts")
                .await
                .expect_err("corrupt breakpoints must abort the rename");

        assert!(matches!(err, AppError::Dap(_)), "got {err:?}");
        assert!(
            project_dir.join("a.ts").exists(),
            "预检失败时文件必须原地不动"
        );
        assert!(!project_dir.join("b.ts").exists());
    }
}
