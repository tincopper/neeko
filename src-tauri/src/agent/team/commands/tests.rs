//! 团队命令层单元测试（
//! 仅拍平一层 `mod tests`，避免 `module_inception`）。
//!
//! 两条源码级判据（`every_team_command_is_registered_in_the_invoke_handler` /
//! `the_local_entry_does_not_depend_on_the_mcp_vocabulary`）扫描的是**本目录的生产文件**
//! （`mod.rs` + 命令子模块 + `ids.rs`）；本测试文件自身不在扫描范围内。

use super::ids::require_id;
use super::*;
use crate::agent::team::admission::LaunchableAgent;
use crate::agent::team::launch::no_endpoint;
use crate::agent::team::resume::{self, TeamResumeReport};
use crate::agent::team::types::{RolePreset, TeamState, TeamTask};
use crate::agent::team::view::{self, MemberDetail};
use crate::common::error::AppError;

/// **注册判据**：`#[tauri::command]` 的集合与 `neeko_invoke_handler!` 的列表必须双向一致。
///
/// # 为什么这条边两侧的单测都天然绕过
///
/// 漏注册一行的症状是**前端** `command not found`（`invoke("team_close")` 被拒），而
/// - 后端的每条命令测试都**直接调函数**（注册与否无关）；
/// - 前端测试用 mock 的 `invoke`（不需要真命令名存在）。
///
/// 2026-11-03 的独立审计确认了这一点：从 `lib.rs` 删掉 `team_close,` 之后，
/// 全量 2761 条测试一条不红。注册表是**宏表**，不是类型 —— 编译器不会替你数。
///
/// 两个方向都有真实形态：
/// - **前向**（漏注册）：函数写着、命令调不到 —— 本用例点名缺哪一个；
/// - **反向**（死注册 / 指错域）：列表里留着本模块早已没有的名字（或路径指到了
///   `hooks::commands` 里的同名命令）—— 名字相同不等于域相同。
///
/// `concat!` 是必需的：`include_str!` 会把本用例自己也读进来，裸字面量会匹配到断言本身。
#[test]
fn every_team_command_is_registered_in_the_invoke_handler() {
    let source = concat!(
        include_str!("mod.rs"),
        include_str!("ids.rs"),
        include_str!("lifecycle.rs"),
        include_str!("members.rs"),
        include_str!("observe.rs"),
        include_str!("tasks.rs"),
    );
    let declared = tauri_command_names(source);
    assert!(
        declared.len() >= 10,
        "只抽到 {} 条 `#[tauri::command]`（{:?}）：解析规则漂了，早先 10 条",
        declared.len(),
        declared
    );
    // 每条属性都必须真的挂上一个函数（否则下面两个方向的比对都少一格）。
    let attribute_lines = source
        .lines()
        .filter(|line| line.trim() == concat!("#[tauri::", "command]"))
        .count();
    assert_eq!(
        declared.len(),
        attribute_lines,
        "有 `#[tauri::command]` 后面没跟 `pub (async) fn`：{:?}",
        declared
    );

    // 注册表：**只认本模块的路径**（别的域的同名命令不算数）。
    let registry = include_str!("../../../neeko_invoke_handler.rs");
    let prefix = concat!("agent::team::", "commands::");
    let mut registered: Vec<String> = Vec::new();
    let mut rest = registry;
    while let Some(at) = rest.find(prefix) {
        let after = &rest[at + prefix.len()..];
        let name: String = after
            .chars()
            .take_while(|c| c.is_ascii_alphanumeric() || *c == '_')
            .collect();
        assert!(
            !name.is_empty(),
            "`{prefix}` 后面没有命令名：注册表被截断或换了写法，本用例的解析需要同步"
        );
        registered.push(name);
        rest = after;
    }
    assert!(
        !registered.is_empty(),
        "`neeko_invoke_handler!` 里一条团队命令都没有 —— 团队面板的所有入口都会 `command not found`"
    );

    let mut missing: Vec<&str> = declared
        .iter()
        .map(String::as_str)
        .filter(|name| !registered.iter().any(|registered| registered == name))
        .collect();
    missing.sort_unstable();
    assert!(
        missing.is_empty(),
        "这些 `#[tauri::command]` 没有注册进 `neeko_invoke_handler!`：{missing:?} —— \
         前端调到它们时是 `command not found`，而后端（直调函数）与前端的\
         （mock `invoke`）单测都不会红"
    );

    let mut dead: Vec<&str> = registered
        .iter()
        .map(String::as_str)
        .filter(|name| !declared.iter().any(|declared| declared == name))
        .collect();
    dead.sort_unstable();
    dead.dedup();
    assert!(
        dead.is_empty(),
        "注册表里有 commands.rs 中不存在的团队命令：{dead:?}（删了函数留下注册，\
         或路径指到了别的域的同名命令 —— 名字相同不等于域相同）"
    );
}

/// 抽出 `#[tauri::command]` 之后的函数名（`pub async fn` / `pub fn`，允许中间夹属性与注释）。
///
/// 只认「**整行就是这条属性**」：模块文档里提到它（`//! 团队域的 \`#[tauri::command]\`…`）
/// 不算声明 —— 否则会给后面第一个函数挂上一个莫须有的“已声明”。
fn tauri_command_names(source: &str) -> Vec<String> {
    let marker = concat!("#[tauri::", "command]");
    let mut names: Vec<String> = Vec::new();
    let mut lines = source.lines();
    while let Some(line) = lines.next() {
        if line.trim() != marker {
            continue;
        }
        for next in lines.by_ref() {
            let candidate = next.trim();
            let Some(rest) = candidate
                .strip_prefix("pub async fn ")
                .or_else(|| candidate.strip_prefix("pub fn "))
            else {
                continue;
            };
            names.push(rest.split('(').next().unwrap_or(rest).trim().to_owned());
            break;
        }
    }
    names
}

/// 命令载荷的**线上键名**必须与前端镜像一致（camelCase）。
///
/// 这条测试的存在理由是一次真实事故：`TeamSession` 少了 `#[serde(rename_all = "camelCase")]`，
/// 于是前端收到的是 `{ team_id, terminal_id, ... }`，而它读的是 `session.teamId` /
/// `session.terminalId` —— 表现是「团队『undefined』已建立，但队长进程没有落地」：
/// 命令成功、队长 PTY 也在跑，界面上却什么都没发生。
///
/// 为什么断言**键集**而不是字段值：字段名对了不代表 wire 上名字对了，序列化口径只能从
/// JSON 侧看。为什么还要扫一遍下划线：新增载荷时漏加属性是同一个错误，而它在结构体
/// 定义处完全看不出来。
#[test]
fn every_command_payload_uses_camel_case_wire_keys() {
    let session = TeamSession {
        team_id: "tm_1".into(),
        member_id: "lead@tm_1".into(),
        terminal_id: Some("term-1".into()),
        endpoint_url: "http://127.0.0.1:1/team/mcp".into(),
        lead_agent_id: "claude-code".into(),
    };
    let launchable = LaunchableAgent {
        agent_id: "pi".into(),
        refusal: Some("nope".into()),
    };
    let closed = ClosedReply {
        team_id: "tm_1".into(),
        member_id: Some("w1@tm_1".into()),
        members_closed: vec!["w1@tm_1".into()],
        members_failed: Vec::new(),
        team_state: TeamState::Closing,
        notes: vec!["note".into()],
    };

    // 团队配置面的两个载荷也走 IPC（面板建队前/后都读它）。
    let options = crate::agent::team::options::default_options(0);
    // 团队清单（重启后重开自己的队）：行 + 截断标记。
    let teams = view::TeamList {
        teams: Vec::new(),
        truncated: false,
    };
    // 成员详情（抽屉）：成员行 + 任务 + 待批队列 + 事件流。
    let member_detail = MemberDetail {
        member: crate::agent::team::fixtures::fixture_member_status("w1@tm_1"),
        tasks: Vec::new(),
        tasks_truncated: false,
        awaiting_approval: Vec::new(),
        events: vec![view::MemberEventView {
            id: 7,
            at: 1,
            kind: "claim".into(),
            actor: "w1@tm_1".into(),
            subject: Some("t1".into()),
            detail: None,
        }],
        events_truncated: true,
    };

    // 恢复报告（`team_resume`）：四个桶 + 团队 id。前端按 `resumed` / `skippedAlreadyLive`
    // 分支渲染，所以键名是跨栈契约（与 `ClosedReply` 同一纪律）。
    let resumed = TeamResumeReport {
        team_id: "tm_1".into(),
        resumed: vec!["w1@tm_1".into()],
        skipped_already_live: vec!["w2@tm_1".into()],
        cold: vec![resume::ColdMember {
            member_id: "lead@tm_1".into(),
            reason: resume::ColdReason::NoNativeSession,
        }],
        failed: vec![resume::MemberFailure {
            member_id: "w3@tm_1".into(),
            error: "pty refused".into(),
        }],
    };

    // 角色库命令的载荷（v19）：`team_role_list` 的行形态。
    let role = RolePreset {
        name: "研究员".into(),
        preamble: "Research only.".into(),
        cli_preference: Some("claude-code".into()),
        approval_policy: Some(crate::agent::team::types::ApprovalPolicy::Queue),
        default_workspace: Some(crate::agent::team::types::Workspace::ReadOnly),
        created_at: 1,
    };

    // 重试命令的载荷：`team_task_retry` 返回更新后的**任务行**（前端据此就地刷新）。
    let retried_task = TeamTask {
        id: "t1".into(),
        team_id: "tm_1".into(),
        title: "do it".into(),
        body: "body".into(),
        state: crate::agent::team::types::TeamTaskState::Pending,
        owner: None,
        assignee: Some("w1@tm_1".into()),
        workspace: crate::agent::team::types::Workspace::Shared,
        depends_on: vec![],
        claimed_at: None,
        lease_ttl: 1800,
        summary: None,
        summary_truncated: false,
        artifacts: vec![],
        reclaim_count: 0,
    };

    let payloads = [
        ("TeamSession", serde_json::to_value(&session).unwrap()),
        ("RolePreset", serde_json::to_value(&role).unwrap()),
        ("TeamTask", serde_json::to_value(&retried_task).unwrap()),
        (
            "LaunchableAgent",
            serde_json::to_value(&launchable).unwrap(),
        ),
        ("TeamOptions", serde_json::to_value(&options).unwrap()),
        (
            "TeamOptions.defaults",
            serde_json::to_value(&options.defaults).unwrap(),
        ),
        ("TeamList", serde_json::to_value(&teams).unwrap()),
        ("ClosedReply", serde_json::to_value(&closed).unwrap()),
        ("TeamResumeReport", serde_json::to_value(&resumed).unwrap()),
        (
            "TeamResumeReport.cold",
            serde_json::to_value(&resumed.cold[0]).unwrap(),
        ),
        (
            "TeamResumeReport.failed",
            serde_json::to_value(&resumed.failed[0]).unwrap(),
        ),
        (
            "MemberDetail",
            serde_json::to_value(&member_detail).unwrap(),
        ),
        (
            "MemberDetail.member",
            serde_json::to_value(&member_detail.member).unwrap(),
        ),
        (
            "MemberEventView",
            serde_json::to_value(&member_detail.events[0]).unwrap(),
        ),
    ];

    for (name, json) in payloads {
        let keys: Vec<&str> = json
            .as_object()
            .unwrap_or_else(|| panic!("{name} 必须是对象"))
            .keys()
            .map(String::as_str)
            .collect();
        assert!(
            keys.iter().all(|key| !key.contains('_')),
            "{name} 的线上键名必须是 camelCase，实际 {keys:?}"
        );
    }

    let session_json = serde_json::to_value(&session).unwrap();
    let mut sorted: Vec<&str> = session_json
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    sorted.sort_unstable();
    assert_eq!(
        sorted,
        vec![
            "endpointUrl",
            "leadAgentId",
            "memberId",
            "teamId",
            "terminalId"
        ],
        "前端的 TeamSession 镜像依赖这五个键"
    );
}

/// **源码级判据**：本地入口不得依赖 MCP 的词汇。
///
/// # 为什么只能看源码
///
/// 「本地入口不该依赖 MCP 的词汇」是把 `plan_close` 搬进 `execution` 的**唯一**理由。
/// 一旦有人把工具回复的类型 import 回来（为了省一次映射），这条裁决就被悄悄推翻了，而
/// **所有行为测试依然是绿的** —— 两种写法都跑得通，差别只在依赖方向上。所以判据只能
/// 读源码。
///
/// `concat!` 是必需的：`include_str!` 会把本测试自己也读进来，字面量会匹配到断言本身。
#[test]
fn the_local_entry_does_not_depend_on_the_mcp_vocabulary() {
    let source = concat!(
        include_str!("mod.rs"),
        include_str!("ids.rs"),
        include_str!("lifecycle.rs"),
        include_str!("members.rs"),
        include_str!("observe.rs"),
        include_str!("tasks.rs"),
    );
    for needle in [concat!("mc", "p::"), concat!("Tool", "Reply")] {
        assert!(
            !source.contains(needle),
            "团队命令层生产文件里出现了 `{needle}` —— 本地入口不该认识工具回复（MCP 词汇）：\
             副作用用 `execution::Effect`，结果用 `execution::EffectOutcome`"
        );
    }
}

/// 空白 id 是**入参错误**，不是 `NotFound`：两者对面板的含义完全不同
/// （「你传错了」vs「它不在了」），而空串几乎只能是面板的 bug。
#[test]
fn an_id_is_validated_before_reaching_the_manager() {
    let err = require_id("   ".to_string(), "team_id").expect_err("空白 id");
    assert!(matches!(err, AppError::InvalidInput(_)), "{err:?}");
    assert!(err.to_string().contains("team_id"), "{err}");
    assert_eq!(require_id(" tm_1 ".to_string(), "team_id").unwrap(), "tm_1");
}

/// 建队前（`team_id = None`）的目录就是**全局默认**：池子 = 全部可启动、默认值 = 默认值、
/// 成员数 = 0。
///
/// 保护的不变量：面板在用户还没建队时也必须能渲染可选项；而它渲染的必须是**同一条**
/// 推导（`options::default_options`）—— 面板自己拼一份的话，用户勾完选项进入「已建队」
/// 视图的那一刻会看到两份不同的清单。
#[test]
fn the_pre_team_catalogue_is_the_global_default() {
    let catalogue = crate::agent::team::options::default_options(0);
    assert_eq!(catalogue.defaults.member_count, 0);
    assert_eq!(
        catalogue.defaults.max_members,
        crate::agent::team::types::DEFAULT_MAX_MEMBERS
    );
    assert!(
        !catalogue.members.is_empty(),
        "本机至少有一个可启动的成员 CLI（准入表里的 A 档）"
    );
    assert!(catalogue.defaults.allowed_agent_ids.len() == catalogue.members.len());
}

/// 端点缺失的两种调用拿到同一句理由（它们是同一个前提）。
#[test]
fn a_missing_endpoint_has_one_readable_reason() {
    let err = no_endpoint();
    assert!(matches!(err, AppError::Unsupported(_)), "{err:?}");
    assert!(err.to_string().contains("team mcp endpoint"), "{err}");
}
