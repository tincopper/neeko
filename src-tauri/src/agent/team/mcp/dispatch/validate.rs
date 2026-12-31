//! 入参校验 —— 原始 JSON → 类型化值（**纯解析**，不读 `TeamManager`）。
//!
//! 只做「线协议形状 → 类型 + 可读错误」；需要读团队 / 成员 / 任务行的解析在
//! [`super::resolve`]。错误文案点名工具与参数，是写给队长模型看的提示。

use crate::agent::team::mcp::schema::UPDATABLE_STATES;
use crate::agent::team::types::{Artifact, ArtifactKind, TeamTaskState, Workspace};
use crate::common::error::AppError;

use super::core::DEFAULT_LEASE_TTL_SECS;

// ═══════════════════════════════════════════════════════════════════
// 入参校验辅助
// ═══════════════════════════════════════════════════════════════════
/// 必填字符串：缺失 / 类型错 / 空白都给出可读错误（点名工具与参数）。
pub(super) fn required_str<'a>(
    wire: &str,
    args: &'a serde_json::Value,
    key: &str,
) -> Result<&'a str, AppError> {
    match args.get(key) {
        Some(serde_json::Value::String(value)) if !value.trim().is_empty() => Ok(value),
        Some(serde_json::Value::String(_)) => Err(AppError::InvalidInput(format!(
            "`{key}` for {wire} must not be empty"
        ))),
        Some(_) => Err(AppError::InvalidInput(format!(
            "`{key}` for {wire} must be a string"
        ))),
        None => Err(AppError::InvalidInput(format!(
            "missing required argument `{key}` for {wire}"
        ))),
    }
}

/// 可选字符串：缺失 = `None`，类型错 = 可读错误。
///
/// **不得**用 `args.get(key).and_then(Value::as_str)`：那会把 `workspace: 42`
/// 静默降级成「没给」，于是一个写错的任务会落到 `Workspace::Shared` —— 看起来成功、
/// 实际在错的 cwd 里干活。
pub(super) fn optional_str<'a>(
    wire: &str,
    args: &'a serde_json::Value,
    key: &str,
) -> Result<Option<&'a str>, AppError> {
    match args.get(key) {
        None => Ok(None),
        Some(serde_json::Value::String(value)) => Ok(Some(value)),
        Some(_) => Err(AppError::InvalidInput(format!(
            "`{key}` for {wire} must be a string"
        ))),
    }
}

/// 解析 wire 形式的状态串（依赖 `types` 的 snake_case 口径，那道字面量已被
/// `types::tests::enum_wire_names_are_the_documented_snake_case` 钉住）。
pub(super) fn parse_any_state(wire: &str, raw: &str) -> Result<TeamTaskState, AppError> {
    serde_json::from_value::<TeamTaskState>(serde_json::Value::String(raw.to_owned())).map_err(
        |_| {
            AppError::InvalidInput(format!(
                "unknown task state `{raw}` for {wire}; known: pending, claimed, in_progress, \
                 awaiting_approval, done, failed, blocked, proposed"
            ))
        },
    )
}

/// 只允许工具可写的三态（[`UPDATABLE_STATES`]）。
pub(super) fn parse_updatable_state(wire: &str, raw: &str) -> Result<TeamTaskState, AppError> {
    let state = parse_any_state(wire, raw)?;
    if UPDATABLE_STATES.contains(&state) {
        return Ok(state);
    }
    let allowed = UPDATABLE_STATES
        .iter()
        .map(|state| {
            serde_json::to_value(state)
                .ok()
                .and_then(|value| value.as_str().map(str::to_owned))
                .unwrap_or_default()
        })
        .collect::<Vec<_>>()
        .join(" / ");
    Err(AppError::InvalidInput(format!(
        "task state `{raw}` is internal; {wire} accepts only {allowed}"
    )))
}

/// 可选的 `workspace`（`task_create` 的**字符串**形态）：本步只接受 `shared` / `read_only`。
///
/// `worktree` 需要先建树（P4 §4.1），而**字符串形态无法携带路径** —— 所以这里不是
/// "忘了支持"，而是"这个入参形状表达不了"。需要隔离时用 `team_spawn` 的对象形态
/// （它带 `path`），不要给 `task_create` 加一个没有路径的 `worktree`。
pub(super) fn workspace_arg(wire: &str, args: &serde_json::Value) -> Result<Workspace, AppError> {
    match optional_str(wire, args, "workspace")? {
        None | Some("shared") => Ok(Workspace::Shared),
        Some("read_only") => Ok(Workspace::ReadOnly),
        Some(other) => Err(AppError::InvalidInput(format!(
            "`workspace` for {wire} accepts `shared` or `read_only`; an isolated worktree needs a \
             path, so pass it to `team_spawn` instead; got `{other}`"
        ))),
    }
}

/// 拒绝控制字符（`\0` / `\n` / `\r` / `\t` …）。
///
/// # 为什么这是一条**跨字段**的判据
///
/// 这里校验的三个字符串最终都会离开 JSON 世界，进入不能再转义的地方：
///
/// | 落点 | 谁 | 不可转义的原因 |
/// | --- | --- | --- |
/// | env | `NEEKO_TEAM_MEMBER_ID`（`name`） | OS 层 env 不允许 NUL，`Command::env` 直接 panic |
/// | argv | `--model <value>`、CLI 启动参数 | 同上，`Command::arg` 遇到 NUL 也 panic |
/// | 文件系统 | `workspace.path` | 路径里的 NUL 无法表示为 `CString` |
/// | 单行日志 / sentinel | 全部三者 | `\n` 会把一行劈成两行，扫描器与日志解析同时错位 |
///
/// 同一个判据、同一句错误文案 —— 三个字段各自复制一份的话，未来加第四个注入点时
/// 必然漏一处，而漏掉的表现是 2.5b 在跨平台 spawn 时 panic。
/// `pub(crate)`：建队时的配置校验（`bootstrap::validate_config` 的 `default_model`）与
/// `team_spawn` 的 `model` 入参必须用**同一份**判据 —— 两份判据会漂移，而漂移的表现是
/// 「面板接受了这个默认值，起进程时 panic」。
pub(crate) fn reject_control_chars(wire: &str, field: &str, value: &str) -> Result<(), AppError> {
    if value.chars().any(char::is_control) {
        return Err(AppError::InvalidInput(format!(
            "`{field}` for {wire} must not contain control characters (a NUL cannot be \
             passed to an env var, an argv element or a path; a newline breaks one-line \
             logs and sentinel scanning); got `{}`",
            value.escape_debug()
        )));
    }
    Ok(())
}

/// 成员名最大字符数（**标识符**预算，不是标题预算）。
///
/// 名字同时是：`TeamMember.id` 的前半（`{name}@{team}`）、`NEEKO_TEAM_MEMBER_ID` 的 env 值、
/// 日志行的一段、`team_status` 花名册里的一格。三条都是「单行小载荷」，所以给它一个
/// 与通知标题（`MAX_TITLE_CHARS = 80`）同量级的上限；超出就**拒绝**而不是截断 ——
/// 截断会把两个不同的名字悄悄压成同一个 id。
const MEMBER_NAME_MAX_CHARS: usize = 64;

/// 成员名：**入口即 sanitize**（design §5.4「`{name}@{team}` 落库前 sanitize」）。
///
/// 三条判据，每条都对应一个具体的坏结果：
///
/// | 判据 | 否则会发生什么 |
/// | --- | --- |
/// | 不含 `@` | `{name}@{team}` 的解析错位 —— 身份可伪造（`evil@w1@tm_1` 与 `evil` 前缀混淆） |
/// | 不含控制字符 | `\0` 会让 2.5b 的 `Command::env` **panic**（OS 层面 env 不允许 NUL）；`\n`/`\r` 会把一行日志与 sentinel 行劈成两行 |
/// | ≤ [`MEMBER_NAME_MAX_CHARS`] | 一个模型随手写的长串把花名册与每次 `tools/call` 的载荷撑大（同一件事实在 N 个成员上叠加） |
///
/// **非空不在这里判**：[`required_str`] 已经对每个字符串入参做了「trim 后非空」，
/// 再判一次就是给同一条规则造第二个源（而且那条分支从公开路径到不了）。
///
/// 措辞是「拒绝」不是「清洗」：这里的字符串是**标识符**，静默改写会让队长拿到的 id
/// 与它请求的名字不一致，而它下一步还要用这个 id 派活。
pub(super) fn member_name(wire: &str, raw: &str) -> Result<String, AppError> {
    let name = raw.trim();
    if name.contains('@') {
        return Err(AppError::InvalidInput(format!(
            "`name` for {wire} must not contain `@`: member ids are `{{name}}@{{team}}`, \
             so the name `{name}` would make the id ambiguous"
        )));
    }
    reject_control_chars(wire, "name", name)?;
    let chars = name.chars().count();
    if chars > MEMBER_NAME_MAX_CHARS {
        return Err(AppError::InvalidInput(format!(
            "`name` for {wire} is {chars} characters; the limit is {MEMBER_NAME_MAX_CHARS} \
             (the name is the first half of the member id, an env value and a one-line label)"
        )));
    }
    Ok(name.to_owned())
}

/// R2：`task_update.artifacts` 的 wire 解析（`[{"kind": "...", "value": "..."}]`）。
///
/// kind 是**封闭枚举**（`ArtifactKind` 的三个变体）；value 必须非空。路径安全（红线 8）
/// 在 manager 的 `validate_artifacts` —— 本层只负责把 wire 翻译成类型，不重复判据。
pub(super) fn artifacts_arg(
    wire: &str,
    args: &serde_json::Value,
) -> Result<Option<Vec<Artifact>>, AppError> {
    let Some(raw) = args.get("artifacts") else {
        return Ok(None);
    };
    let Some(arr) = raw.as_array() else {
        return Err(AppError::InvalidInput(format!(
            "`artifacts` for {wire} must be an array of {{kind, value}}"
        )));
    };
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let kind_raw = item.get("kind").and_then(|v| v.as_str()).ok_or_else(|| {
            AppError::InvalidInput(format!(
                "each artifact for {wire} needs a string `kind` (path | commit | pull_request)"
            ))
        })?;
        let value = item.get("value").and_then(|v| v.as_str()).ok_or_else(|| {
            AppError::InvalidInput(format!(
                "each artifact for {wire} needs a non-empty string `value`"
            ))
        })?;
        if value.is_empty() {
            return Err(AppError::InvalidInput(format!(
                "`artifacts[].value` for {wire} must be non-empty"
            )));
        }
        let kind = match kind_raw {
            "path" => ArtifactKind::Path,
            "commit" => ArtifactKind::Commit,
            "pull_request" => ArtifactKind::PullRequest,
            other => {
                return Err(AppError::InvalidInput(format!(
                    "`artifacts[].kind` for {wire} must be one of path | commit | pull_request, \
                     got `{other}`"
                )))
            }
        };
        out.push(Artifact {
            kind,
            value: value.to_owned(),
        });
    }
    Ok(Some(out))
}

/// 可选的 `lease_ttl`（秒）：必须是正整数（`<= 0` 会让任务一被认领就到期）。
pub(super) fn lease_ttl_arg(wire: &str, args: &serde_json::Value) -> Result<i64, AppError> {
    match args.get("lease_ttl") {
        None => Ok(DEFAULT_LEASE_TTL_SECS),
        Some(value) => match value.as_i64() {
            Some(ttl) if ttl > 0 => Ok(ttl),
            _ => Err(AppError::InvalidInput(format!(
                "`lease_ttl` for {wire} must be a positive integer (seconds)"
            ))),
        },
    }
}
