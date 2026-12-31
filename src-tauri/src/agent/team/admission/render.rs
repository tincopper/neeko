//! 启动参数模板渲染（纯函数，无 I/O）。

use super::types::TOKEN_ENV_PLACEHOLDER;
use crate::agent::team::identity::TEAM_TOKEN_ENV;
use crate::common::error::AppError;

// ─────────────────────── 模板渲染（纯函数，无 I/O） ──────────────

/// 一次渲染需要的值 —— 全部由调用方（`execution::plan_member_spawn`）组装。
///
/// 这些值必须是**已算好的字符串**而不是源数据：把 `serde_json` 拼装搬到这里会让
/// 「模板渲染」认识 MCP 配置的形状，而那是执行层的事（同一依赖方向也避免 admission → execution）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RenderContext {
    /// 完整 MCP 配置 JSON（`{{mcp_config}}` 的替换值）。
    pub mcp_config: String,
    /// 团队 MCP 端点 URL。
    pub url: String,
    /// 成员凭证**明文**。
    pub token: String,
    /// 凭证 env 的名字 —— **恒为 [`TEAM_TOKEN_ENV`]**（构造时填，不给调用方改的机会）。
    pub token_env: String,
    /// 角色 preamble 全文（`{{preamble}}` 的替换值）。
    ///
    /// `None` = 这次渲染没有角色上下文。它**不是**空字符串的别名：模板引用了
    /// `{{preamble}}` 而这里是 `None` 时，渲染必须报错 —— 否则 CLI 会带着一条空的系统
    /// 提示启动（那个故障与「根本没有 preamble」无法区分）。
    pub preamble: Option<String>,
}

impl RenderContext {
    /// 用四份输入 + 常量 [`TEAM_TOKEN_ENV`] 构造。
    ///
    /// `token_env` 没有参数位：它不是一个自由值，而是“本仓凭证 env 的名字”这件事本身。
    /// `preamble` 是 `Option<&str>` 而不是默认空串：调用方必须**显式**回答“这次有没有角色
    /// 上下文”，而“忘了传”在渲染时会变成一条错误，而不是一个空参数。
    #[must_use]
    pub fn new(mcp_config: String, url: &str, token: &str, preamble: Option<&str>) -> Self {
        Self {
            mcp_config,
            url: url.to_owned(),
            token: token.to_owned(),
            token_env: TEAM_TOKEN_ENV.to_owned(),
            preamble: preamble.map(str::to_owned),
        }
    }

    /// 占位符名 → 它的值。**未知名字返回 `None`**（调用方据此报错，而不是留字面量）。
    fn value(&self, name: &str) -> Option<&str> {
        match name {
            "mcp_config" => Some(&self.mcp_config),
            "url" => Some(&self.url),
            "token" => Some(&self.token),
            "token_env" => Some(&self.token_env),
            "preamble" => self.preamble.as_deref(),
            _ => None,
        }
    }
}

/// 把一份 argv 模板渲染成真实参数表。
///
/// # 行为（三条都是判据）
///
/// 1. 占位符可以**嵌在更长的参数里**：`--header x-neeko-team-token={{token}}` 是 pi 的
///    实测写法，只做“整元素等于占位符”的替换会让它把 `{{token}}` 原样发给 CLI。
/// 2. **未知占位符 = 错误**，不是原样保留：`--url {{uurl}}` 若无提示地发出去，成员会带着
///    一个拼错的 URL 启动 —— “起得来、连不上”是最难查的失败形态（红线 14 的同一理由）。
/// 3. 没有 `{{` 的参数原样输出（模板里大多数参数就是字面量）。
///
/// 错误类型是 `Unsupported`：模板来自静态数据表，走到这里说明数据本身不自洽 ——
/// 宁可拒启动，不可静默降级。
pub fn render_argv(template: &[&str], ctx: &RenderContext) -> Result<Vec<String>, AppError> {
    template.iter().map(|arg| render_arg(arg, ctx)).collect()
}

/// 渲染**单个**参数（[`render_argv`] 的元素级实现）。
fn render_arg(arg: &str, ctx: &RenderContext) -> Result<String, AppError> {
    let mut out = String::with_capacity(arg.len());
    let mut rest = arg;
    while let Some(start) = rest.find("{{") {
        out.push_str(&rest[..start]);
        let after = &rest[start + 2..];
        // 没有配对的 `}}` ⇒ 名字就是后面剩下的全部（错误信息里能看见拼错的那段）。
        let end = after.find("}}").unwrap_or(after.len());
        let name = &after[..end];
        let value = ctx
            .value(name)
            .ok_or_else(|| missing_placeholder(name, ctx))?;
        out.push_str(value);
        rest = if end < after.len() {
            &after[end + 2..]
        } else {
            ""
        };
    }
    out.push_str(rest);
    Ok(out)
}

/// 占位符拿不到值时的**唯一**错误出口。
///
/// 两条拆开是因为它们的修法不同：
/// - `{{preamble}}` 是**已知**占位符，缺的是这次调用没给角色上下文（执行层忘了传）；
/// - 其余名字是模板写错了（拼错），只能在数据行里改。
///
/// 两者都**不**允许静默降级：前者会把 `--append-system-prompt ""` 发给 CLI（一个不知道自己
/// 是队长的队长），后者会把 `{{token}}` 当参数发出去。
fn missing_placeholder(name: &str, ctx: &RenderContext) -> AppError {
    if name == "preamble" && ctx.preamble.is_none() {
        return AppError::Unsupported(
            "an argv template asks for `{{preamble}}` but this render carries no role preamble; \
             refusing instead of handing the CLI an empty system prompt (a member that never \
             learns what it is looks exactly like a team that is not doing anything)"
                .to_string(),
        );
    }
    unknown_placeholder(name)
}

/// 未知占位符的错误文报。
fn unknown_placeholder(name: &str) -> AppError {
    AppError::Unsupported(format!(
        "an MCP argv template references the placeholder `{name}`, which no renderer knows; \
         refusing instead of passing the literal text to the CLI (a literal placeholder on a \
         command line is a silent misconfiguration), known placeholders are: \
         mcp_config, url, token, token_env, preamble"
    ))
}

/// 这份模板是否需要**凭证 env**（即它引用了 `{{token_env}}`）。
///
/// # 为何判断在模板上而不是在 CLI 上
///
/// `bearer_token_env_var` 那一族只收 env **名字**，值必须从子进程环境里读 —— 而要不要
/// 注入那份 env，完全由「模板里有没有 `{{token_env}}`」决定。挂在模板上就不需要
/// 按 agent id 的等值分支（红线 15），且新增一家 CLI 只需加一行数据。
#[must_use]
pub fn needs_credentials_env(template: &[&str]) -> bool {
    template
        .iter()
        .any(|arg| arg.contains(TOKEN_ENV_PLACEHOLDER))
}
