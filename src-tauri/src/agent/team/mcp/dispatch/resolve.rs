//! 需要读状态的解析 —— 团队 / 成员 / 任务行的查找，以及 `team_spawn` 的缺省值推导。
//!
//! 与 [`super::validate`] 的分界：这里每个函数都要 `&TeamManager`（读团队配置、成员行、
//! 板上任务）；纯 JSON 形状的解析留在 `validate`。

use crate::agent::team::execution;
use crate::agent::team::manager::TeamManager;
use crate::agent::team::types::{
    ApprovalPolicy, RolePreset, TaskRef, Team, TeamMember, TeamTask, Workspace,
};
use crate::common::error::AppError;

use super::validate::{member_name, optional_str, reject_control_chars, required_str};

/// 团队必须存在（读配置类工具的入口：`team_options` 与 `team_spawn` 都要它的池 / 默认值）。
pub(super) fn team_of(manager: &TeamManager, team_id: &str) -> Result<Team, AppError> {
    manager
        .team(team_id)
        .ok_or_else(|| AppError::NotFound(format!("team `{team_id}` is not loaded")))
}

/// 成员必须**存在于本队**；外队成员与不存在一律 `NotFound`（不泄漏别队花名册）。
pub(super) fn member_of_team(
    manager: &TeamManager,
    team_id: &str,
    member_id: &str,
) -> Result<TeamMember, AppError> {
    match manager.member(member_id) {
        Some(member) if member.team_id == team_id => Ok(member),
        _ => Err(AppError::NotFound(format!(
            "member `{member_id}` is not in team `{team_id}`"
        ))),
    }
}

/// 任务必须存在且**属于本队** —— 返回它的 [`TaskRef`] 与任务行。
///
/// # 这是本文件**唯一**构造 `TaskRef` 的地方（语义分界）
///
/// 工具面的线上形状仍然只有 `task_id`（不给模型一个伪造 / 写错 `team_id` 的机会）：
/// 队从 `principal.team_id`（token 里声明的）来。所以「拼 `(team_id, task_id)`」这个动作
/// 必须只有一个落点 —— 散落的拼接一旦漏了队（或用了别处的队），症状是**静默读到别队的
/// 同名任务**，比任何报错都难查（红线 12 的同一条纪律）。
///
/// 局部 `member_of_team` / `task_of_team` 这种「先按 id 取，再比 team」的写法在这里
/// **不能**沿用：那种形状的前提是 id 全局唯一，而现在 `t1` 在每个队都有。
pub(super) fn task_of_team(
    manager: &TeamManager,
    team_id: &str,
    task_id: &str,
) -> Result<(TaskRef, TeamTask), AppError> {
    let key = TaskRef::new(team_id, task_id);
    match manager.task(&key) {
        Some(task) => Ok((key, task)),
        None => Err(AppError::NotFound(format!(
            "task `{task_id}` is not on team `{team_id}`'s board"
        ))),
    }
}

/// `workspace`（**对象**，与 `task_create` 的字符串形态不同）：`kind` 必填，
/// `worktree` 还必须有**绝对**的 `path`。
///
/// # 为什么返回 `Option`
///
/// 缺省（`None`）≠「落到 shared」：缺省值的来源是**团队配置**
/// （`Team.default_workspace`），由调用方补。在这里返回 `Workspace::Shared` 会把
/// 「团队说默认用 worktree」这一条静默吃掉。
///
/// 缺 `kind` 仍然报错（那是**给了但形状不对**，与「没给」是两件事）。
/// 缺 `path` 时报错而不是降级成 `Shared`：那是「以为在做隔离的活，实际与别的成员
/// 共用同一个 cwd」，而共享 cwd 下的 hook 归因只能靠 env（design §5.4）。
/// `path` 还要过 [`reject_control_chars`]（NUL 无法表示为文件系统路径）。
///
/// # 为何本层就要求绝对路径（红线 8 的入口一半）
///
/// 本层不触盘（不 `canonicalize`、不校验是否落在团队根下）——那是执行层在**消费**
/// 这个路径之前的事。但“消费”不会是别的：2.5b 用它 `git worktree` / 起 PTY，
/// 而那里的相对路径会按进程 cwd 解析。所以相对路径在这里就是一条**已定的错误**，
/// 只是失败点被推迟到很远的地方。放到入口拒，错误信息才能说清“我期望什么”。
///
/// 执行层的剩余义务（必须写在它的文档里）：`canonicalize()` + 校验落在团队
/// `project_path` 之下。
pub(super) fn spawn_workspace(
    wire: &str,
    args: &serde_json::Value,
) -> Result<Option<Workspace>, AppError> {
    let Some(value) = args.get("workspace") else {
        // 缺省：由团队配置填（`Team.default_workspace`），不是常量。
        return Ok(None);
    };
    let Some(object) = value.as_object() else {
        return Err(AppError::InvalidInput(format!(
            "`workspace` for {wire} must be an object with a `kind`"
        )));
    };
    let kind = match object.get("kind") {
        Some(serde_json::Value::String(kind)) => kind.as_str(),
        Some(_) => {
            return Err(AppError::InvalidInput(format!(
                "`workspace.kind` for {wire} must be a string"
            )))
        }
        None => {
            return Err(AppError::InvalidInput(format!(
                "missing `workspace.kind` for {wire}"
            )))
        }
    };
    match kind {
        "shared" => Ok(Some(Workspace::Shared)),
        "read_only" => Ok(Some(Workspace::ReadOnly)),
        "worktree" => match object.get("path") {
            Some(serde_json::Value::String(path)) if !path.trim().is_empty() => {
                reject_control_chars(wire, "workspace.path", path)?;
                let path = std::path::PathBuf::from(path.trim());
                if !path.is_absolute() {
                    return Err(AppError::InvalidInput(format!(
                        "`workspace.path` for {wire} must be absolute; `{}` would be resolved \
                         against the process cwd when the worktree is created",
                        path.display()
                    )));
                }
                Ok(Some(Workspace::Worktree { path }))
            }
            _ => Err(AppError::InvalidInput(format!(
                "`workspace.path` for {wire} is required when `kind` is `worktree`"
            ))),
        },
        other => Err(AppError::InvalidInput(format!(
            "`workspace.kind` for {wire} must be one of shared, read_only, worktree; got `{other}`"
        ))),
    }
}

/// 生效的 `approval_policy`：入参优先，**缺省取团队的 `default_approval_policy`**。
///
/// 缺省不是常量 `Queue`：那是团队列的缺省值，不是这里写死的值 —— 用户在面板上把默认改成
/// `Bypass` 之后，不传这个参数的 spawn 必须拿到 `Bypass`，否则那条配置从未生效过。
///
/// 走 serde 而不是手写 `match`：枚举的 wire 字面量只有一个源（
/// `types::tests::enum_wire_names_are_the_documented_snake_case` 钉着），手写一份
/// 字符串匹配就是给同一个闭集造第二个名字。
/// 生效的 persona：入参优先，缺省取团队的 `default_persona`；名字必须在角色库里。
///
/// 空白串拒绝（与 `model` 同一判据：避免把拼错当成「没给」）；未知 ⇒ `NotFound` 并
/// 列出可用名单（同池子拒绝）。`None` = 无人设，成员拿到的 argv 与旧版本逐字节一致。
pub(super) fn resolve_persona(
    manager: &TeamManager,
    wire: &str,
    args: &serde_json::Value,
    team: &Team,
    agent_id: &str,
) -> Result<Option<RolePreset>, AppError> {
    let requested = match optional_str(wire, args, "persona")? {
        None => {
            // 成员位预设（面板池位下拉）：该 agent 的 role_hint 优先于团队缺省 ——
            // 它比「给全队的缺省」更具体。队长不传 persona 时预设自动生效。
            team.role_hints
                .iter()
                .find(|hint| hint.agent_id == agent_id)
                .map(|hint| hint.persona.as_str())
                .or(team.default_persona.as_deref())
        }
        Some(raw) if raw.trim().is_empty() => {
            return Err(AppError::InvalidInput(format!(
                "`persona` for {wire} must not be empty (omit it to use the team default)"
            )));
        }
        Some(raw) => Some(raw.trim()),
    };
    match requested {
        None => Ok(None),
        Some(name) => manager.resolve_role(name).map(Some),
    }
}

pub(super) fn spawn_approval_policy(
    wire: &str,
    args: &serde_json::Value,
    team: &Team,
    persona: Option<&RolePreset>,
) -> Result<ApprovalPolicy, AppError> {
    let Some(raw) = optional_str(wire, args, "approval_policy")? else {
        // persona 的预设比团队泛用缺省更具体：显式参数缺位时先问它。
        if let Some(policy) = persona.and_then(|p| p.approval_policy) {
            return Ok(policy);
        }
        return Ok(team.default_approval_policy);
    };
    serde_json::from_value::<ApprovalPolicy>(serde_json::Value::String(raw.to_owned())).map_err(
        |_| {
            AppError::InvalidInput(format!(
                "unknown `approval_policy` `{raw}` for {wire}; known: interactive, queue, bypass"
            ))
        },
    )
}

/// 生效的 `model`：入参优先，**缺省取团队的 `default_model`**（`None` = 该 CLI 自己的默认）。
///
/// 两个来源走**同一个**判据：空白串拒绝（避免把拼错当成「没给」），控制字符拒绝
/// （这个值最终作为 `--model <value>` 进 argv，NUL 会让 `Command::arg` panic）。
/// 团队默认值也过一遍 —— 它同样会进 argv，而它是从面板（外部输入）来的。
pub(super) fn spawn_model(
    wire: &str,
    args: &serde_json::Value,
    team: &Team,
) -> Result<Option<String>, AppError> {
    let chosen = match optional_str(wire, args, "model")? {
        None => team.default_model.as_deref(),
        Some(raw) if raw.trim().is_empty() => {
            return Err(AppError::InvalidInput(format!(
                "`model` for {wire} must not be empty (omit it to use the team default)"
            )))
        }
        Some(raw) => Some(raw.trim()),
    };
    let Some(model) = chosen else {
        return Ok(None);
    };
    let model = model.trim();
    reject_control_chars(wire, "model", model)?;
    Ok(Some(model.to_owned()))
}

/// 可选的 `depends_on`：每一项必须是本队已有任务（否则板上会多一条永不满足的边）。
pub(super) fn depends_on_arg(
    manager: &TeamManager,
    team_id: &str,
    wire: &str,
    args: &serde_json::Value,
) -> Result<Vec<String>, AppError> {
    let Some(value) = args.get("depends_on") else {
        return Ok(Vec::new());
    };
    let Some(items) = value.as_array() else {
        return Err(AppError::InvalidInput(format!(
            "`depends_on` for {wire} must be an array of task ids"
        )));
    };
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        let Some(dependency) = item.as_str() else {
            return Err(AppError::InvalidInput(format!(
                "`depends_on` for {wire} must be an array of task ids"
            )));
        };
        task_of_team(manager, team_id, dependency)?;
        out.push(dependency.to_owned());
    }
    Ok(out)
}

/// 可选的 `assignee`：给了就必须是本队成员（与 `team_send.to` 同一种寻址：
/// `name@team_id`）。
///
/// # 为什么拒绝必须在写入之前，且必须列出本队成员
///
/// `claim_task` 的指派闸门只比对 member id、不查队 —— 一个「别队的 `x9@tm_2`」会把这件活
/// 锁给一个永远不会来认领的人：板上出现一张永远没人接的卡，而没有任何报错。所以校验点
/// 在这里（决定层），与 `team_send` 同一处判据（`member_of_team`）。
///
/// 清单也要真列出来：只说「不行」不说「有谁」，队长只能把回合花在枚举花名册上。
/// 拼法复用 [`execution::join_ids`]（错误信息里的 id 清单只有一份实现）。
/// `assignee`（**必填**）：一个成员 id，可以是已落库的成员，也可以是**计划中的**
/// `name@<team_id>`（成员行还没 spawn）。
///
/// # 为什么必须允许「计划中的成员」
///
/// 参与人数由任务板决定，而不是由可用 CLI 池决定。要能做到「先写任务带指派 → 只为板上
/// 出现的指派起人」，`assignee` 就不能要求成员已落库 —— 否则顺序被倒过来，队长只能先把
/// 池子填满再派活（真实现场：2 个任务起了 4 个成员，且 `assignee` 全部留空）。
/// 名字用 [`member_name`] 的同一套 sanitize（与 `team_spawn.name` 同源），队后缀必须与
/// `principal.team_id` 逐字相等 —— 跨队 id 会把这块活锁给一个永远不会来认领的人。
pub(super) fn assignee_arg(
    manager: &TeamManager,
    team_id: &str,
    wire: &str,
    args: &serde_json::Value,
) -> Result<String, AppError> {
    let raw = required_str(wire, args, "assignee")?;
    assignee_value(manager, team_id, wire, raw)
}

/// `assignee` 的**唯一**校验实现：`task_create` 的必填指派与 `task_retry` 的可选改派
/// 都走这里 —— 校验规则（本队成员 / 未 spawn 的计划成员 `name@{team_id}`）只写一遍，
/// 两个入口不许各写一份。`manager::retry_task` 也会调它（本地命令没有本文件的 vocabulary，
/// 但校验不能因此变成两份 —— manager → dispatch 的 import 与 `reject_control_chars`
/// 同一条先例）。
pub(crate) fn assignee_value(
    manager: &TeamManager,
    team_id: &str,
    wire: &str,
    raw: &str,
) -> Result<String, AppError> {
    // 已落库成员：归属判据只有一份（`member_of_team`）。
    if let Ok(member) = member_of_team(manager, team_id, raw) {
        return Ok(member.id);
    }
    let roster: Vec<String> = manager
        .members_of(team_id)
        .into_iter()
        .map(|member| member.id)
        .collect();
    let Some((name, suffix)) = raw.rsplit_once('@') else {
        return Err(AppError::InvalidInput(format!(
            "`assignee` for {wire} must be a member id `name@{team_id}`; \
             got `{raw}`. Members of this team: {}",
            execution::join_ids(&roster)
        )));
    };
    if suffix != team_id {
        return Err(AppError::NotFound(format!(
            "member `{raw}` belongs to another team, so it cannot be assigned a task in \
             `{team_id}`; members of this team: {}",
            execution::join_ids(&roster)
        )));
    }
    // 名字与 `team_spawn.name` 同一个 sanitize + trim，两侧生成的 id 因此必然一致。
    let name = member_name(wire, name)?;
    if name.is_empty() {
        return Err(AppError::InvalidInput(format!(
            "`assignee` for {wire} must have a non-empty name before `@{team_id}`"
        )));
    }
    Ok(format!("{name}@{team_id}"))
}

/// 本队的下一个任务 id：`t{seq}`，`seq` 来自本队板的水位线（空板 = `t1`）。
///
/// 极薄是刻意的：命名空间规则（队内单调 / `GLOB` / 数值序 / 为什么可以整表重建）
/// 全部归 [`crate::agent::team::store::TeamStore::next_task_seq`] —— 这里只做
/// 「seq → `t{n}`」这一句拼接，不重复推导任何规则，也**不**自己 `+1`。
pub(super) fn next_task_id(manager: &TeamManager, team_id: &str) -> Result<String, AppError> {
    Ok(format!("t{}", manager.store().next_task_seq(team_id)?))
}
