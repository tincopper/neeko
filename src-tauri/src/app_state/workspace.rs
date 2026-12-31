//! 项目 / Workspace 解析访问器：把 `project_id` + 可选 worktree 解析成执行目标与
//! [`ResolvedWorkspace`]，以及项目范围的归属判定。
//!
//! 领域规则（路径匹配、`WorkspaceRef::resolve`、`ProjectScope::resolve`）留在各自域；
//! 组合根只做「读项目快照 → 委托」的编排。

use super::core::{AppStateWrapper, ResolvedWorkspace};
use crate::common::executor::factory::ExecTarget;
use crate::common::git::WorkspaceRef;
use crate::AppError;

impl AppStateWrapper {
    /// 项目根路径 → 执行环境（v15 行团队执行层的**兼容**环境来源）。
    ///
    /// # 为什么 v16 起不再是主路径
    ///
    /// 团队行现在带 `project_id`（环境的归属），执行层按 id 精确查表
    /// （[`crate::agent::team::execution::environment_source`]）。路径反查只留给
    /// **v16 之前建的行**：它对 Neeko 自己的工作树（`~/.neeko/worktrees/<name>`，按设计在项目
    /// 目录**之外**）永远匹配不上 —— 那正是「从工作树开团队必失败」的根因。
    ///
    /// 仍然不能用「把环境复制进团队行」来绕：`ProjectEnvironment::Remote` 内含 SSH 认证，
    /// 复制就是给同一份秘密造第二个存放点。所以团队行只记 id，环境仍向项目库要
    /// （`Project.environment` 是权威）。
    ///
    /// # 为什么在组合根
    ///
    /// 它是**唯一**同时认识团队域与项目域的地方。放进任何一侧都会让那一侧反向依赖对方的
    /// 数据模型（团队域依赖 `ProjectManager`，或项目域依赖 `Team`）。
    ///
    /// # 阻塞（红线 3）
    ///
    /// `canonicalize` 是 I/O：项目快照在调用线程取（纯内存拷贝），归一化与匹配进阻塞池。
    pub async fn project_environment_for_path(
        &self,
        path: &std::path::Path,
    ) -> Result<crate::core::project::ProjectEnvironment, AppError> {
        let projects: Vec<(std::path::PathBuf, crate::core::project::ProjectEnvironment)> = self
            .project_manager
            .lock()
            .map_err(AppError::from)?
            .list_projects()
            .into_iter()
            .map(|project| (project.path, project.environment))
            .collect();
        let target = path.to_path_buf();
        self.runtime
            .spawn_blocking(move || crate::core::project::environment_for_path(&projects, &target))
            .await
            .map_err(|err| {
                AppError::Unknown(format!(
                    "resolving the project of a team root failed: {err}"
                ))
            })?
    }
    /// 项目 → (执行环境, 项目路径) 的**单次快照**。
    ///
    /// 需要同时拿到两者的调用方（如终端创建）用本访问器，避免两次加锁；
    /// [`Self::resolve_project`] 亦由它派生（同一份读取逻辑，不重复）。
    pub fn project_context(
        &self,
        project_id: &str,
    ) -> Result<(crate::core::project::ProjectEnvironment, String), AppError> {
        // 合法 project id 绝不含 NUL —— 它只可能来自「复合 WorkspaceKey（`id\0wt`）误当裸 id」
        // （历史事故：前端把 tab 空间键塞进身份槽位 → 后端按精确匹配失败）。显式拒绝优于
        // 按 NotFound 处理：后者会把排障引向「项目缺失」，掩盖真正的身份污染。
        if project_id.contains('\0') {
            return Err(AppError::InvalidInput("Invalid project id".into()));
        }
        let manager = self.project_manager.lock().map_err(AppError::from)?;
        let project = manager
            .get_project(project_id)
            .ok_or_else(|| AppError::NotFound(format!("Project not found: {project_id}")))?;
        Ok((
            project.environment.clone(),
            project.path.to_string_lossy().to_string(),
        ))
    }

    /// Resolve project path and a matching ExecTarget by project ID.
    pub fn resolve_project(&self, project_id: &str) -> Result<(ExecTarget, String), AppError> {
        let (environment, path) = self.project_context(project_id)?;
        Ok((environment.to_exec_target(), path))
    }

    /// 解析**核心**（唯一实现）：项目 + worktree → [`ResolvedWorkspace`]。
    ///
    /// 单次读项目、单次 `spawn_blocking`，[`Self::resolve_workspace`]
    /// （git/file 域）与 [`Self::resolve_workspace_target_with_env`]（终端等需要项目环境）
    /// 都是它的**投影** —— 两个外观共享同一实现，不会漂移。
    ///
    /// **异步**：解析内含 `exists` / `canonicalize`（阻塞 fs），故「项目根 + worktree」两次解析
    /// 在**同一次** `spawn_blocking` 内完成（红线 3）—— 一次线程池 hop，且两次解析共用同一时刻的
    /// fs 视图。线程池 panic / 运行时关停才走 `AppError::Unknown`，领域错误逐字保留。
    async fn resolve_workspace_core(
        &self,
        project_id: &str,
        worktree_path: Option<&str>,
    ) -> Result<ResolvedWorkspace, AppError> {
        let (environment, project_root) = self.project_context(project_id)?;
        let target = environment.to_exec_target();
        let task_target = target.clone();
        let task_project_id = project_id.to_string();
        let task_worktree_path = worktree_path.map(str::to_string);
        let repo = tokio::task::spawn_blocking(move || {
            WorkspaceRef::resolve(
                &task_project_id,
                &project_root,
                task_worktree_path.as_deref(),
                &task_target,
            )
        })
        .await
        .map_err(|e| AppError::Unknown(e.to_string()))?
        .map_err(AppError::from)?;
        Ok((environment, target, repo))
    }

    /// 项目 + worktree 路径 → **Workspace身份**（[`WorkspaceRef`]）与执行环境。
    ///
    /// 取代旧的 `path_guard::resolve_validated_work_dir`（校验时 canonicalize、返回时丢弃，
    /// 于是同一工作树可有多种字符串身份）。校验、归一化与「路径等于项目根 → 主仓」的收敛都在
    /// [`WorkspaceRef::resolve`] 内；本方法只是 [`Self::resolve_workspace_core`] 的投影。
    pub async fn resolve_workspace(
        &self,
        project_id: &str,
        worktree_path: Option<&str>,
    ) -> Result<(ExecTarget, crate::common::git::WorkspaceRef), AppError> {
        let (_environment, target, repo) = self
            .resolve_workspace_core(project_id, worktree_path)
            .await?;
        Ok((target, repo))
    }

    /// 执行地址 → **单元范围的归属判定器**（会话列表 / 搜索 / 后续域共用）。
    ///
    /// 放在组合根而不是某个域里：它只回答「这个地址对哪些路径负责」，与消费方语义无关。
    /// 单元根的校验与身份铸造仍只在 [`Self::resolve_workspace_target`] 之后的
    /// [`crate::common::git::UnitScope::resolve`] 里发生。
    pub async fn resolve_unit_scope(
        &self,
        workspace: &crate::common::git::WorkspaceSession,
    ) -> Result<crate::common::git::UnitScope, AppError> {
        let (target, repo) = self.resolve_workspace_target(workspace).await?;
        crate::common::git::UnitScope::resolve(&target, &repo)
            .await
            .map_err(AppError::from)
    }

    /// 项目身份 → **项目的归属范围**（History 列表 / 搜索 / 扫描的唯一解析入口）。
    ///
    /// 一个项目有 1+N 个工作区（主 checkout + linked worktree），而 Neeko 的工作树按设计落在
    /// 项目目录**之外**（`~/.neeko/worktrees/<name>`）。「整个项目的历史」因此不能用一条路径
    /// 表达：根集合 = 项目登记根 + `git worktree list` + **团队行记录过的工作区根**。
    ///
    /// # 为什么团队记录也算注册事实
    ///
    /// 成员会话的 cwd 是团队根，而团队根可能是一个已经 `git worktree remove` 掉的工作树
    /// （转录还在）。团队行记录的 `workspace_worktree` 是「这个目录属于本项目」的**登记事实**
    /// —— 不靠字符串反推（红线 12）。v16 之前的旧行（空 `project_id`）不属于任何项目，跳过。
    ///
    /// # Errors
    /// 未知 `project_id` ⇒ `NotFound`（与 [`Self::resolve_workspace_core`] 同一台阶：
    /// 「有没有这个项目」是能力前置，不是一次事后失败）。
    pub async fn project_scope(
        &self,
        project_id: &str,
    ) -> Result<crate::common::git::ProjectScope, AppError> {
        let (environment, project_root) = self.project_context(project_id)?;

        // 团队记录的工作区根（内存镜像的锁内无 I/O）。同一个路径可能被多个队记录，去重交给
        // `ProjectScope`（它按身份去重，不在这里再写一份判据）。
        let recorded: Vec<std::path::PathBuf> = self
            .team_manager
            .teams()
            .into_iter()
            .filter(|team| !team.project_id.is_empty() && team.project_id == project_id)
            .map(|team| {
                team.workspace_worktree
                    .clone()
                    .unwrap_or_else(|| team.project_path.clone())
            })
            .collect();

        crate::common::git::ProjectScope::resolve(
            &environment.to_exec_target(),
            std::path::Path::new(&project_root),
            &recorded,
        )
        .await
        .map_err(AppError::from)
    }

    /// 文件/通用命令的统一入口：**Workspace 目标 → (执行环境, 已解析 [`WorkspaceRef`])**。
    ///
    /// 与 [`Self::resolve_workspace`] 同源（委托），使「按 Workspace 寻址」的命令不必各自拼
    /// `project_id` + `worktree_path` —— 地址是一个值对象（[`crate::common::git::WorkspaceSession`]）。
    pub async fn resolve_workspace_target(
        &self,
        workspace: &crate::common::git::WorkspaceSession,
    ) -> Result<(ExecTarget, crate::common::git::WorkspaceRef), AppError> {
        self.resolve_workspace(&workspace.project_id, workspace.worktree_path.as_deref())
            .await
    }

    /// [`Self::resolve_workspace_target`] 的**全投影**：额外返回项目环境。
    ///
    /// 需要项目级产物落点（终端主题等）的命令用本入口一次解析取齐，不必再单独
    /// [`Self::project_environment`]（那会二次读项目）。与前者同源（同一 `resolve_workspace_core`）。
    pub async fn resolve_workspace_target_with_env(
        &self,
        workspace: &crate::common::git::WorkspaceSession,
    ) -> Result<ResolvedWorkspace, AppError> {
        self.resolve_workspace_core(&workspace.project_id, workspace.worktree_path.as_deref())
            .await
    }

    /// Resolve a project's execution environment.
    ///
    /// 由 [`Self::project_context`] 派生：两者是同一份"按 id 读项目"逻辑的两个投影，
    /// 不各自持锁查表（否则改 `NotFound` 文案或查表方式时要改两处）。
    pub fn project_environment(
        &self,
        project_id: &str,
    ) -> Result<crate::core::project::ProjectEnvironment, AppError> {
        Ok(self.project_context(project_id)?.0)
    }

    /// Resolve the execution environment for the active project.
    pub fn active_project_environment(
        &self,
    ) -> Result<crate::core::project::ProjectEnvironment, AppError> {
        let id = self
            .active_project_id
            .lock()
            .map_err(AppError::from)?
            .clone()
            .ok_or_else(|| {
                AppError::NotFound(
                    "No active project — cannot resolve execution environment".into(),
                )
            })?;
        self.project_environment(&id)
    }

    /// Resolve execution environment by project filesystem path.
    ///
    /// 匹配规则属项目域（[`crate::project::lookup::environment_for_path`]）；
    /// 组合根只负责读出项目列表。
    pub fn environment_for_project_path(
        &self,
        project_path: &str,
    ) -> Result<crate::core::project::ProjectEnvironment, AppError> {
        let projects = self
            .project_manager
            .lock()
            .map_err(AppError::from)?
            .list_projects();
        crate::project::lookup::environment_for_path(&projects, project_path)
    }
}
