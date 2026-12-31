//! View unit tests (moved verbatim from the former inline `#[cfg(test)] mod tests`).

use super::*;
use crate::agent::team::fixtures::{
    fixture_member, fixture_task_with_body, fixture_team, RecordingNotifier, TEAM, W1,
};
use crate::agent::team::manager::TeamManager;
use crate::agent::team::store::TeamStore;
use crate::agent::team::types::{
    DoneVerification, MemberRole, MemberSignal, MemberState, TaskRef, Team, TeamMember, TeamState,
    TeamTask, TeamTaskState, WorkerChannel, Workspace,
};
use crate::common::error::AppError;
use crate::common::utils::time::now_millis;
use std::sync::Arc;

const LEAD: &str = "lead@tm_1";
const W2: &str = "w2@tm_1";

/// 任务详情的**步骤轨迹**：body 与 summary 并存（开工文档不被完成内容覆盖），
/// 事件按 subject = 任务 id 取出（claim → update → 信号的顺序即步骤）。
#[test]
fn task_detail_keeps_body_summary_and_step_events() {
    let manager = seeded();
    let key = TaskRef::new(TEAM, "t1");
    manager
        .create_task(TeamTask {
            id: "t1".into(),
            team_id: TEAM.into(),
            title: "do it".into(),
            body: "# 开工文档\n\n先写失败测试".into(),
            state: TeamTaskState::Pending,
            owner: None,
            assignee: None,
            workspace: Workspace::Shared,
            depends_on: vec![],
            claimed_at: None,
            lease_ttl: 1800,
            summary: None,
            summary_truncated: false,
            artifacts: vec![],
            reclaim_count: 0,
        })
        .unwrap();
    // seeded() 已带 w1/w2（成员夹具）；claim 只需要成员在场。
    manager.claim_task(&key, W1, 900).unwrap();
    manager
        .update_task(
            &key,
            W1,
            TeamTaskState::Done,
            Some("完成回报：全部通过"),
            None,
            1_000,
        )
        .unwrap();

    let detail = task_detail(&manager, &key).unwrap();
    // body（开工文档）与 summary（完成回报）**并存** —— 完成不覆盖开始。
    assert!(detail.body.contains("开工文档"), "{:?}", detail.body);
    assert_eq!(detail.card.summary.as_deref(), Some("完成回报：全部通过"));
    // 步骤轨迹：claim 与 update（done）都在审计里，最新在前。
    let kinds: Vec<&str> = detail.events.iter().map(|e| e.kind.as_str()).collect();
    assert!(kinds.contains(&"claim"), "{kinds:?}");
    assert!(
        kinds.contains(&crate::agent::team::manager::EVENT_UPDATE),
        "{kinds:?}"
    );
    assert!(detail.events.len() >= 2);
    assert!(!detail.events_truncated);
}

/// 步骤轨迹的**分页**：游标严格向前，且未知任务不返回空页。
///
/// 「未知任务返回空页」是最容易被写出来的一种实现，而它在 UI 上的含义是
/// 「这条任务没有历史」—— 与真实原因（任务没了 / 记录不可查）完全不同。
#[test]
fn task_events_pages_and_rejects_unknown_tasks() {
    let manager = seeded();
    let key = TaskRef::new(TEAM, "t1");
    manager.create_task(task("t1")).expect("t1");
    manager.claim_task(&key, W1, 900).expect("claim");
    manager
        .update_task(&key, W1, TeamTaskState::Done, Some("done"), None, 1_000)
        .expect("update");

    let first = task_events(&manager, &key, None, None).expect("first page");
    assert!(first.events.len() >= 2, "claim + update 都在轨迹里");
    assert!(!first.has_more);
    // 每条都带审计行 id，且严格降序（前端按它去重与翻页）。
    let ids: Vec<i64> = first.events.iter().map(|event| event.id).collect();
    assert!(ids.windows(2).all(|pair| pair[0] > pair[1]), "{ids:?}");

    // 游标取最旧一条：再往前没有了。
    let oldest = *ids.last().expect("at least one");
    let empty = task_events(&manager, &key, Some(oldest), None).expect("tail");
    assert!(empty.events.is_empty(), "严格早于最旧一条 = 没有内容");
    assert!(!empty.has_more);

    // 未知任务 / 未知团队都必须 `NotFound`，不许返回空页冒充「没有历史」。
    for key in [TaskRef::new(TEAM, "t404"), TaskRef::new("tm_404", "t1")] {
        let err = task_events(&manager, &key, None, None).expect_err("未知任务必须失败");
        assert!(matches!(err, AppError::NotFound(_)), "实际：{err:?}");
    }
}

/// 成员详情的事件形状与任务轨迹**同一个类型**：只多 `id`，其余键不漂移。
///
/// 两条读路径共用 `MemberEventView`，所以「给任务那边加了 id、成员那边忘了」
/// 这种半改法必须在本用例里红 —— 它会让前端对同一种行按两种形状读。
#[test]
fn the_member_detail_event_keys_are_the_documented_ones() {
    let manager = seeded();
    manager.create_task(task("t1")).expect("t1");
    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, 900)
        .expect("claim");

    let detail = member_detail(&manager, W1, &NoSessions).expect("detail");
    let json = serde_json::to_value(&detail).expect("serialize");
    let event = &json["events"][0];
    let mut keys: Vec<&str> = event
        .as_object()
        .expect("event object")
        .keys()
        .map(String::as_str)
        .collect();
    keys.sort_unstable();
    assert_eq!(
        keys,
        vec!["actor", "at", "detail", "id", "kind", "subject"],
        "事件形状是跨栈契约：新增/改名都会让前端按错的形状读"
    );
    assert!(event["id"].is_i64(), "id 必须是审计行号（分页游标）");
}

/// `limit` 超上界被**夹住**，不是报错也不是照单全收。
#[test]
fn task_events_clamps_the_page_size() {
    let manager = seeded();
    let key = TaskRef::new(TEAM, "t1");
    manager.create_task(task("t1")).expect("t1");
    manager.claim_task(&key, W1, 900).expect("claim");

    let page = task_events(&manager, &key, None, Some(5000)).expect("page");
    assert!(
        page.events.len() <= MAX_TASK_EVENTS,
        "超过上界要被夹到 {} 条以内",
        MAX_TASK_EVENTS
    );
}

/// 任务详情的**线上键集**就是跨栈契约：与 `src/shared/types/team.ts::TaskDetail`
/// （= `TaskCard` + `body` / `events` / `eventsTruncated`）逐字一致。
///
/// 为什么值得一条测试：这两个名字曾经不一致 —— 后端发 `events` / `eventsTruncated`，
/// 前端类型读 `steps` / `stepsTruncated`。TS 编译期看不见跨栈那套类型，于是它只在
/// 运行时炸：用户点开任务 → `TypeError: undefined is not an object`
/// （`TeamTaskCenterView.tsx` 的 `detail.steps.length`）。这条测试只能钉住后端这一半，
/// 但至少让「后端单侧改名」在 CI 里红，而不是在用户屏幕上红；前端那一半由
/// `TeamTaskCenterView.test.tsx` 的手写电线载荷钉住。
#[test]
fn the_task_detail_json_matches_the_frontend_type() {
    let manager = seeded();
    manager.create_task(task("t1")).expect("t1");

    let detail = task_detail(&manager, &TaskRef::new(TEAM, "t1")).expect("detail");
    let json = serde_json::to_value(&detail).expect("serialize");
    let mut keys: Vec<&str> = json
        .as_object()
        .expect("object")
        .keys()
        .map(String::as_str)
        .collect();
    keys.sort_unstable();
    assert_eq!(
        keys,
        vec![
            "artifacts",
            // `TaskDetail` = `TaskCard`（flatten）+ body/events：卡片的每一列都在，
            // 包括 v24 的 `assignee`（前端 `TaskDetail extends TaskCard`）。
            "assignee",
            "body",
            "claimedAt",
            "dependsOn",
            "events",
            "eventsTruncated",
            "id",
            "leaseTtl",
            "owner",
            "reclaimCount",
            "state",
            "summary",
            "summaryTruncated",
            "teamId",
            "title",
            "workspace",
        ]
    );
}

/// 项目过滤（跟随项目）：匹配的留下，空 `project_id` 的旧行（v16 之前）排除。
#[test]
fn list_teams_scopes_by_project_and_excludes_unattributed_legacy_rows() {
    let manager = seeded();
    let mut legacy = fixture_team("tm_legacy");
    legacy.project_id = String::new(); // v16 之前的旧行：无法归属到任何项目
    manager.create_team(legacy).unwrap();
    let mut other = fixture_team("tm_other");
    other.project_id = "p-other".into();
    manager.create_team(other).unwrap();

    let scoped = list_teams_scoped(&manager, Some("p1"));
    assert_eq!(scoped.teams.len(), 1, "只留 p1 的那一支");
    assert_eq!(scoped.teams[0].team_id, TEAM);
    // 不过滤 = 全部（含旧行与别项目的队）
    assert_eq!(list_teams(&manager).teams.len(), 3);
}

/// 截断在**过滤之后**：先取最近 50 再筛，会让第 51 个之后属于本项目的团队永远消失。
#[test]
fn truncation_applies_after_the_project_filter() {
    let manager = seeded();
    for i in 0..51 {
        let mut t = fixture_team(&format!("tm_f{i}"));
        t.name = format!("f{i}");
        t.project_id = "p1".into();
        t.created_at = 2_000_000_000_000 + i;
        manager.create_team(t).unwrap();
    }

    let scoped = list_teams_scoped(&manager, Some("p1"));
    assert_eq!(scoped.teams.len(), 50, "过滤后按 MAX_LISTED_TEAMS 截断");
    assert!(scoped.truncated, "52 支 p1 队 > 50 ⇒ 必须置截断标记");
}

/// 清单行携带**单元身份**（`project_id` + `workspace_worktree`）与**队长行 id**。
///
/// 侧栏要靠这三列回答两件事：「这个团队属于哪个单元」（红线 12：不从 `projectPath`
/// 拼前缀猜）与「哪条活会话是队长的」。三列都是 `Team` / `team_member` 行上的事实，
/// 本用例钉的是 `list_teams_scoped` 真的把它们**投影**出来了（不是从路径反推）。
#[test]
fn team_list_projects_the_workspace_identity_and_the_lead_row() {
    let manager = seeded();
    // 工作树团队：`workspace_worktree` 是行上的事实，不是从 `project_path` 推的。
    let mut in_worktree = fixture_team("tm_wt");
    in_worktree.workspace_worktree = Some(std::path::PathBuf::from("wt"));
    manager.create_team(in_worktree).unwrap();
    manager
        .add_member(TeamMember {
            role: MemberRole::Lead,
            ..fixture_member("lead@tm_wt", "tm_wt")
        })
        .unwrap();
    // 没有队长行的团队（数据缺陷）：`leadMemberId` 必须是 `null`，不能编一个出来。
    manager.create_team(fixture_team("tm_nolead")).unwrap();
    manager
        .add_member(fixture_member("w9@tm_nolead", "tm_nolead"))
        .unwrap();

    let list = list_teams(&manager);
    let row = |team_id: &str| {
        list.teams
            .iter()
            .find(|row| row.team_id == team_id)
            .unwrap_or_else(|| panic!("清单里没有 {team_id}"))
    };

    // 主 checkout 团队：`None`（不是空串、不是 `project_path`）。
    let main = row(TEAM);
    assert_eq!(main.project_id, "p1");
    assert_eq!(main.workspace_worktree, None, "主 checkout 是 None");
    assert_eq!(main.lead_member_id.as_deref(), Some(LEAD));

    let worktree = row("tm_wt");
    assert_eq!(worktree.project_id, "p1");
    assert_eq!(
        worktree.workspace_worktree.as_deref(),
        Some(std::path::Path::new("wt"))
    );
    assert_eq!(worktree.lead_member_id.as_deref(), Some("lead@tm_wt"));

    let leadless = row("tm_nolead");
    assert_eq!(leadless.lead_member_id, None, "没有队长行 ⇒ null");
    assert_eq!(leadless.workspace_worktree, None);
}

/// 清单行的**线上键集**就是跨栈契约（TS `TeamSummary`）：三列新字段必须是 camelCase。
///
/// 为什么值得一条：`#[serde(rename_all = "camelCase")]` 漏在结构体上时类型仍能编译，
/// 前端读 `undefined` 也不会报错 —— 侧栏的团队行只是**静默不出现**。
#[test]
fn the_team_summary_json_matches_the_frontend_type() {
    let manager = seeded();
    let list = list_teams(&manager);
    let json = serde_json::to_value(&list.teams[0]).expect("serialize");
    let mut keys: Vec<&str> = json
        .as_object()
        .expect("object")
        .keys()
        .map(String::as_str)
        .collect();
    keys.sort_unstable();
    assert_eq!(
        keys,
        vec![
            "createdAt",
            "leadAgentId",
            "leadMemberId",
            "memberCount",
            "name",
            "projectId",
            "projectPath",
            "sealedAt",
            "state",
            "taskDone",
            "taskOpen",
            "taskTotal",
            "teamId",
            "workspaceWorktree",
        ]
    );
}

/// 花名册的**可恢复性**是派生字段：原生 id（成员行）× 续接形态（适配器）。
///
/// qoder 是反例：它**有**原生会话（历史能看），但 `-r/--resume` 只在 `--print` 下有效
/// ⇒ 不能接管一个新进程。两件事必须分开回答 —— 合并成一个 `hasSession` 会让 UI 把
/// 「能看记录」渲染成「可恢复」，而后者点下去必然失败。
#[test]
fn a_member_whose_cli_cannot_resume_is_not_resumable() {
    let manager = TeamManager::new(TeamStore::open_in_memory().expect("in-memory store"));
    manager.create_team(fixture_team(TEAM)).expect("team");
    manager
        .add_member(TeamMember {
            agent_id: "qoder".into(),
            agent_session_id: Some("native-qoder".into()),
            ..fixture_member(W1, TEAM)
        })
        .expect("member");

    let detail = member_detail(&manager, W1, &NoSessions).expect("detail");
    assert_eq!(
        detail.member.agent_session_id.as_deref(),
        Some("native-qoder"),
        "历史仍然可看：原生 id 不得因为不可恢复而被抹掉"
    );
    assert!(!detail.member.resumable, "qoder 没有可用续接形态");
    assert!(!detail.member.sealed);
}

/// 没有原生 id ⇒ 不可恢复（只能新开）；夹具的 claude-code 本来就能续，所以
/// 这一条只拆掉 id 这一个条件。
#[test]
fn a_member_without_a_native_id_is_not_resumable() {
    let manager = TeamManager::new(TeamStore::open_in_memory().expect("in-memory store"));
    manager.create_team(fixture_team(TEAM)).expect("team");
    manager
        .add_member(TeamMember {
            agent_session_id: None,
            ..fixture_member(W1, TEAM)
        })
        .expect("member");

    let detail = member_detail(&manager, W1, &NoSessions).expect("detail");
    assert_eq!(detail.member.agent_session_id, None);
    assert!(!detail.member.resumable);
}

/// 夹具成员的默认形态**确实**可恢复（上面两条反例的前提）。
#[test]
fn a_default_fixture_member_is_resumable() {
    let manager = seeded();
    let detail = member_detail(&manager, W1, &NoSessions).expect("detail");
    assert!(
        detail.member.resumable,
        "夹具是 claude-code + 原生 id，必须可恢复（否则上面两条反例什么都不证明）"
    );
}

fn seeded() -> TeamManager {
    let manager = TeamManager::new(TeamStore::open_in_memory().expect("in-memory store"));
    manager.create_team(fixture_team(TEAM)).expect("team");
    manager
        .add_member(TeamMember {
            role: MemberRole::Lead,
            ..fixture_member(LEAD, TEAM)
        })
        .expect("lead");
    manager.add_member(fixture_member(W1, TEAM)).expect("w1");
    manager.add_member(fixture_member(W2, TEAM)).expect("w2");
    manager
}

/// 花名册必须带出「这个成员此刻跑在哪个 PTY」——但它**不落库**。
///
/// 成员的 PTY 是 Neeko 起的（design §7.1），会话 id 不可能从名字/路径推出来（红线 12）。
/// v22 起这一列不在成员行上：活性只问拥有它的域（红线 17），花名册在构造时注入
/// [`MemberSessionLookup`] 读一次。
#[test]
fn a_roster_row_carries_the_live_terminal_it_runs_in() {
    let manager = seeded();
    let sessions = FakeSessions::only(W1, "term-1");

    let view = team_status_view(&manager, TEAM, &sessions).expect("status");
    let w1 = view
        .members
        .iter()
        .find(|row| row.member_id == W1)
        .expect("w1 在花名册里");

    assert!(w1.session.live);
    assert_eq!(w1.session.terminal_id.as_deref(), Some("term-1"));
    // 另外三项是同一行的「这是谁 / 在哪干活」：缺了它们花名册只剩名字与徽标。
    assert_eq!(w1.agent_id, fixture_member(W1, TEAM).agent_id);
    assert_eq!(w1.channel, WorkerChannel::Pty);
    assert_eq!(w1.workspace, Workspace::Shared);
    // 未封存：这个成员可被继续派活，也可被恢复。
    assert!(!w1.sealed);
}

/// 没有活进程的成员（没起来 / 跑完退了 / 起失败）→ `session.live == false`。
///
/// 前端据此**不给**「打开终端」按钮；后端不替它猜。同一行的其它事实照旧在 ——
/// 缺的是进程，不是这个成员。
#[test]
fn a_member_without_a_live_session_reports_not_live() {
    let manager = seeded();
    let sessions = FakeSessions::only(W1, "term-1");

    let view = team_status_view(&manager, TEAM, &sessions).expect("status");
    let w2 = view
        .members
        .iter()
        .find(|row| row.member_id == W2)
        .expect("w2 在花名册里");
    assert!(!w2.session.live);
    assert_eq!(w2.session.terminal_id, None);
    assert_eq!(w2.agent_id, "claude-code", "成员身份不因没进程而消失");
    // 对照：同一份视图里，有进程的成员仍然活着（证明这一列跟着行走，
    // 不是「全部 false」这种看起来也通过的实现）。
    assert!(view
        .members
        .iter()
        .any(|row| row.member_id == W1 && row.session.live));
}

/// 封存与活性是**两个正交的事实**：`sealed` 是用户意图（落库），`live` 是运行态（问注册表）。
///
/// 这条挡的是最坏的一种混淆：把 `sealed_at` 当活性判据（于是「跑着但用户点了关闭」的成员
/// 在收尾期间被显示成已退出），或反过来把 `live` 当意图判据（于是「进程崩了」被当成
/// 「用户关掉了」，而这两者的恢复动作相反）。
#[test]
fn sealed_and_live_are_independent_facts() {
    let manager = seeded();
    // 一个封存过的成员**同时**还有一个活会话 —— 运行态说「在跑」，意图说「关掉」。
    manager.finish_member_close(W2, 5_000).expect("seal w2");
    let sessions = FakeSessions::only(W2, "term-w2");

    let view = team_status_view(&manager, TEAM, &sessions).expect("status");
    let w2 = view
        .members
        .iter()
        .find(|row| row.member_id == W2)
        .expect("w2 在花名册里");
    assert!(w2.sealed, "用户关掉过 ⇒ sealed");
    assert!(
        w2.session.live,
        "进程还没退干净 ⇒ live（收尾窗口里这两件事本来就不一致）"
    );
}

/// 记录型读接口：只回答被点名的成员，其余一律「没有活会话」。
struct FakeSessions {
    live: std::collections::HashMap<String, String>,
}

impl FakeSessions {
    fn only(member_id: &str, terminal_id: &str) -> Self {
        Self {
            live: [(member_id.to_owned(), terminal_id.to_owned())]
                .into_iter()
                .collect(),
        }
    }
}

impl MemberSessionLookup for FakeSessions {
    fn live_terminal_of(&self, _team_id: &str, member_id: &str) -> Option<String> {
        self.live.get(member_id).cloned()
    }
}

fn task(id: &str) -> TeamTask {
    fixture_task_with_body(id, "派活正文：这段长度无上限，列路径里绝不允许出现")
}

/// 红线 4：**线上**不许出现 `body`。
///
/// 断言的是序列化后的 `Value`，不是结构体字段：结构体没有字段不代表 wire 上没有
/// （`flatten` / `skip_serializing_if` / 手动 impl 都能把它们送出去）。这一条判据的唯一
/// 可靠形态就是「看真正发给前端的那份 JSON」。
/// **三个面必须是同一个成员数**：`team_status`（工具面）/ `team_snapshot`（面板快照）/
/// `list_teams`（团队清单）。
///
/// 各自数一遍是这类缺陷的温床：面板头数 `members.len()`（含队长）、列表行用后端口径
/// （不含队长），于是列表写 3、点进去写 4 —— 用户看到的是同一个事实的两个答案。
#[test]
fn every_face_of_a_team_reports_the_same_member_count() {
    // `seeded()` 已经放了一个队长 + w1 + w2 ⇒ worker 两个。
    let manager = seeded();

    let status = team_status_view(&manager, TEAM, &NoSessions).expect("status");
    let snapshot = team_snapshot(&manager, TEAM, &NoSessions).expect("snapshot");
    let listed = list_teams(&manager).teams.into_iter().next().expect("一行");

    assert_eq!(status.member_count, 2, "worker 两个");
    assert_eq!(snapshot.member_count, status.member_count);
    assert_eq!(listed.member_count, status.member_count);
    // 花名册行数 = 成员数 + 队长：两个数回答两个问题，但**差值是固定的 1**。
    assert_eq!(status.members.len(), status.member_count as usize + 1);
}

#[test]
fn the_snapshot_json_carries_no_task_body() {
    let manager = seeded();
    // 指派的**值**也要真的上到线上（键集对不对只证明“有这个字段”，
    // 把所有行都写成 `None` 也能让键集断言变绿）。
    let mut assigned = task("t1");
    assigned.assignee = Some(W1.into());
    manager.create_task(assigned).expect("t1");

    let snapshot = team_snapshot(&manager, TEAM, &NoSessions).expect("snapshot");
    let json = serde_json::to_value(&snapshot).expect("serialize");

    // 键集逐字钉住：新增字段必须是有意识的决定，而不是顺手把整个 TeamTask 塞进来。
    let mut keys: Vec<&str> = json
        .as_object()
        .expect("object")
        .keys()
        .map(String::as_str)
        .collect();
    keys.sort_unstable();
    assert_eq!(
        keys,
        vec!["memberCount", "members", "tasks", "tasksTruncated", "team"]
    );

    // `team` 子对象把**团队配置**也带给前端（池 / 上限 / 三个缺省值）：前端的 TS 镜像
    // 下一轮才补，所以这里先把线上键集钉住 —— 键名错的症状是「面板上那五项恒为空」，
    // 而它不会报错。
    let mut team_keys: Vec<&str> = json["team"]
        .as_object()
        .expect("team object")
        .keys()
        .map(String::as_str)
        .collect();
    team_keys.sort_unstable();
    for needed in [
        "allowedAgentIds",
        "defaultApprovalPolicy",
        "defaultModel",
        "defaultWorkspace",
        "maxMembers",
    ] {
        assert!(
            team_keys.contains(&needed),
            "快照的 team 里缺 `{needed}`：{team_keys:?}"
        );
    }

    let task_json = json["tasks"][0].as_object().expect("task object");
    let mut task_keys: Vec<&str> = task_json.keys().map(String::as_str).collect();
    task_keys.sort_unstable();
    assert_eq!(
        task_keys,
        vec![
            "artifacts",
            // 计划事实（谁该做）—— 与 `owner`（谁在做）是两列，图上与卡片上都要它。
            "assignee",
            "claimedAt",
            "dependsOn",
            "id",
            "leaseTtl",
            "owner",
            "reclaimCount",
            "state",
            "summary",
            "summaryTruncated",
            // 任务 id 只在队内唯一 ⇒ 卡片必须自带 `teamId`，面板才能凑出
            // `team_task_detail(teamId, taskId)` 的两个参数（不必去猜父级）。
            "teamId",
            "title",
            "workspace",
        ]
    );
    assert!(
        !task_json.contains_key("body"),
        "列载荷里出现了 body（红线 4）：{json}"
    );
    // 指派是**计划事实**：线上的值与写入时一致（不是恒 `None` 的占位）。
    assert_eq!(
        task_json["assignee"],
        serde_json::json!(W1),
        "卡片必须带上被指派者：{json}"
    );
    assert!(
        task_json["owner"].is_null(),
        "指派不是认领：owner 必须仍为空：{json}"
    );
    // 递归兜底：任何层级的键都不得叫 body（防止将来被套进一个子对象）。
    assert!(
        !serde_json::to_string(&json)
            .expect("stringify")
            .contains("\"body\""),
        "快照的任意层级都不得出现 body 键：{json}"
    );
}

/// 点开才拉：`team_task_detail` 必须带回派活正文。
#[test]
fn the_task_detail_returns_the_body() {
    let manager = seeded();
    manager.create_task(task("t1")).expect("t1");

    let detail = task_detail(&manager, &TaskRef::new(TEAM, "t1")).expect("detail");
    assert_eq!(detail.card.id, "t1");
    assert!(detail.body.contains("派活正文"));

    // 线上形态是**平铺**（`flatten`）：面板拿到的是一行，不是一个嵌套对象。
    let json = serde_json::to_value(&detail).expect("serialize");
    assert_eq!(json["id"], "t1");
    assert_eq!(json["body"], detail.body);
}

/// 列载荷上界：超过 [`MAX_BOARD_TASKS`] 时**截断 + 标记**，不静默丢也不报错。
///
/// 任务用循环造（不写 200 个字面量）：这个数字的唯一来源必须是常量本身，测试里再写一遍
/// 字数就等于把上限钉了两遍 —— 改常量时测试会以一个看不懂的理由失败。
#[test]
fn a_board_beyond_the_limit_is_truncated_and_flagged() {
    let manager = seeded();
    for index in 0..=MAX_BOARD_TASKS {
        manager
            .create_task(task(&format!("t{index:04}")))
            .expect("task");
    }

    let snapshot = team_snapshot(&manager, TEAM, &NoSessions).expect("snapshot");
    assert_eq!(snapshot.tasks.len(), MAX_BOARD_TASKS, "列上界必须生效");
    assert!(snapshot.tasks_truncated, "截断必须让面板知道");

    // 未超限时不得误报（否则提示永远亮着，等于没有提示）。
    let small = seeded();
    small.create_task(task("t1")).expect("t1");
    let snapshot = team_snapshot(&small, TEAM, &NoSessions).expect("snapshot");
    assert!(!snapshot.tasks_truncated);
}

/// 未知 id → `NotFound`，且可读信息里带 id（面板据此区分「被关了」与「拉错了」）。
#[test]
fn unknown_ids_are_not_found() {
    let manager = seeded();

    let err = team_snapshot(&manager, "tm_missing", &NoSessions).expect_err("未知团队");
    assert!(matches!(err, AppError::NotFound(_)), "{err:?}");
    assert!(err.to_string().contains("tm_missing"), "{err}");

    let err = task_detail(&manager, &TaskRef::new(TEAM, "t404")).expect_err("未知任务");
    assert!(matches!(err, AppError::NotFound(_)), "{err:?}");
    assert!(err.to_string().contains("t404"), "{err}");

    let err = team_status_view(&manager, "tm_missing", &NoSessions).expect_err("未知团队");
    assert!(matches!(err, AppError::NotFound(_)), "{err:?}");
}

/// AC2：成员 `turn_completed` 但任务仍 `in_progress` ⇒ 花名册上是
/// 「空闲 ⚠ 未声明」（`idle` + `unverified`），且任务**留在进行中**。
///
/// 这条断言是面板那个徽标的唯一数据来源：只有 `state` 的话「空闲」与「空闲但没声明」
/// 长得一模一样，用户会以为活干完了。
#[test]
fn a_member_that_only_finished_its_turn_shows_idle_and_unverified() {
    let manager = seeded();
    manager.create_task(task("t1")).expect("t1");
    let now = now_millis();
    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, now)
        .expect("claim");
    manager
        .update_task(
            &TaskRef::new(TEAM, "t1"),
            W1,
            TeamTaskState::InProgress,
            None,
            None,
            now,
        )
        .expect("in_progress");

    // L1：回合结束（没有任何 `task_update(done)`）。
    manager
        .observe_signal(W1, MemberSignal::TurnCompleted, now + 10)
        .expect("signal");

    let snapshot = team_snapshot(&manager, TEAM, &NoSessions).expect("snapshot");
    let member = snapshot
        .members
        .iter()
        .find(|row| row.member_id == W1)
        .expect("w1 在花名册里");
    assert_eq!(member.state, MemberState::Idle, "回合结束 = 空闲");
    assert_eq!(
        member.verification,
        DoneVerification::Unverified,
        "没有显式声明 ⇒ 未声明（AC2 的 ⚠）"
    );

    let task_row = snapshot
        .tasks
        .iter()
        .find(|row| row.id == "t1")
        .expect("t1 在板上");
    assert_eq!(
        task_row.state,
        TeamTaskState::InProgress,
        "「说完了」不等于「做完了」：任务必须留在进行中列"
    );

    // 反向：显式声明之后同一行必须变成 verified（否则 ⚠ 永远擦不掉）。
    manager
        .update_task(
            &TaskRef::new(TEAM, "t1"),
            W1,
            TeamTaskState::Done,
            Some("done"),
            None,
            now + 20,
        )
        .expect("done");
    let snapshot = team_snapshot(&manager, TEAM, &NoSessions).expect("snapshot");
    let member = snapshot
        .members
        .iter()
        .find(|row| row.member_id == W1)
        .expect("w1");
    assert_eq!(member.verification, DoneVerification::Verified);
}

/// 读路径（面板会反复调用）**零脉冲**且不改代数。
///
/// 少了这条，「快照里发一次脉冲」这种写法（看起来无害）会让前端陷入
/// 「收到脉冲 → 拉快照 → 又收到脉冲」的自维持循环。
#[test]
fn building_a_snapshot_emits_no_pulse() {
    let manager = seeded();
    manager.create_task(task("t1")).expect("t1");
    let recorder = Arc::new(RecordingNotifier::new());
    manager.set_notifier(recorder.clone());
    let before = manager.epoch();

    let _ = team_snapshot(&manager, TEAM, &NoSessions).expect("snapshot");
    let _ = team_status_view(&manager, TEAM, &NoSessions).expect("status");
    let _ = task_detail(&manager, &TaskRef::new(TEAM, "t1")).expect("detail");
    let _ = member_detail(&manager, W1, &NoSessions).expect("member detail");

    assert!(recorder.pulses().is_empty(), "读路径不得发脉冲");
    assert_eq!(manager.epoch(), before, "读路径不得改动代数");
}

/// 花名册的租约剩余秒由在飞任务推导（`None` 与 `Some(0)` 语义不同）。
#[test]
fn the_roster_derives_lease_remaining_from_the_live_task() {
    let manager = seeded();
    manager.create_task(task("t1")).expect("t1");
    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, now_millis())
        .expect("claim");

    let snapshot = team_snapshot(&manager, TEAM, &NoSessions).expect("snapshot");
    let w1 = snapshot
        .members
        .iter()
        .find(|row| row.member_id == W1)
        .expect("w1");
    let remaining = w1.lease_remaining_secs.expect("在飞任务必须有租约剩余秒");
    assert!((0..=1_800).contains(&remaining), "剩余秒 {remaining} 越界");
    let lead = snapshot
        .members
        .iter()
        .find(|row| row.member_id == LEAD)
        .expect("lead");
    assert_eq!(
        lead.lease_remaining_secs, None,
        "无在飞任务 = None（不是 0）"
    );
    assert_eq!(lead.role, MemberRole::Lead);
}

// ───────────────────────────────────────────────────────────────
// 两个面的口径（`team_status` 与团队清单）
// ───────────────────────────────────────────────────────────────

/// **同一个队，两个面必须报同一个成员数**（机器形式）。
///
/// # 靶子
///
/// `team_status` 的花名册**含队长**（队长也要在面板上被看见），而团队清单行的
/// `memberCount` **不含队长**。面板头部一度用 `members.length`、列表行用 `memberCount`
/// —— 同一个队于是显示两个成员数，而偏差只在「刚好卡在上限」时才被当成 bug。
///
/// 所以 `TeamStatusView.member_count` 与 `TeamSummary.member_count` 必须来自**同一个**
/// 访问器（`TeamManager::member_count`），这条断言是那件事的唯一机器判据。
#[test]
fn the_two_faces_of_a_team_report_the_same_member_count() {
    let manager = seeded();
    // 已 `Offline` 的成员仍计入（它是上限判据的事实，见 `TeamSummary::member_count` 的文档）。
    manager.finish_member_close(W2, 5_000).expect("close w2");

    let status = team_status_view(&manager, TEAM, &NoSessions).expect("status");
    let list = list_teams(&manager);
    let summary = list
        .teams
        .iter()
        .find(|row| row.team_id == TEAM)
        .expect("本队在清单里");

    assert_eq!(
        status.member_count, summary.member_count,
        "`team_status` 与 `team_list` 必须是同一个数（同一份推导）"
    );
    // 口径：**不含队长**（花名册含队长，所以两者恒差 1 是正常的 —— 这正是不能拿
    // `members.len()` 当成员数的原因）。
    assert_eq!(status.member_count, 2, "两个 worker（含已 Offline 的 w2）");
    assert_eq!(
        status.members.len(),
        3,
        "花名册含队长（所以 `members.length` 不能当成员数）"
    );
}

// ───────────────────────────────────────────────────────────────
// 成员详情（抽屉的数据源 + AC5 待批队列）
// ───────────────────────────────────────────────────────────────

/// 一个手里有活、有待批、也干完过一件活的成员 —— 三个桶各一行，外加别人的一行。
fn seeded_with_member_work() -> TeamManager {
    let manager = seeded();
    for id in ["t_live", "t_await", "t_done", "t_other"] {
        manager.create_task(task(id)).expect("task");
    }
    manager
        .claim_task(&TaskRef::new(TEAM, "t_live"), W1, 1_000)
        .expect("claim");
    manager
        .update_task(
            &TaskRef::new(TEAM, "t_live"),
            W1,
            TeamTaskState::InProgress,
            None,
            None,
            1_100,
        )
        .expect("in_progress");
    manager
        .claim_task(&TaskRef::new(TEAM, "t_await"), W1, 1_000)
        .expect("claim");
    manager
        .update_task(
            &TaskRef::new(TEAM, "t_await"),
            W1,
            TeamTaskState::AwaitingApproval,
            None,
            None,
            1_100,
        )
        .expect("awaiting");
    manager
        .claim_task(&TaskRef::new(TEAM, "t_done"), W1, 1_000)
        .expect("claim");
    manager
        .update_task(
            &TaskRef::new(TEAM, "t_done"),
            W1,
            TeamTaskState::Done,
            Some("done"),
            None,
            1_100,
        )
        .expect("done");
    manager
        .claim_task(&TaskRef::new(TEAM, "t_other"), W2, 1_000)
        .expect("claim");
    manager
}

/// AC5 待批队列必须是 `tasks` 的**子集** —— 哪怕任务多到被截断。
///
/// # 靶子
///
/// `awaiting_approval` 若从**截断前**的 `active` 里筛，超过 [`MAX_BOARD_TASKS`] 个在飞任务
/// 时它就会包含 `tasks` 里没有的卡片。抽屉顶部于是出现一个点不开的待批项（面板拿它的 id
/// 去拉详情只会得到 `NotFound`），而这一条恰好违反了该字段自己的文档（「是 `tasks` 的子集」）。
///
/// 造法：先塞满 [`MAX_BOARD_TASKS`] 个 `pending` 任务（排序靠前，占满截断窗口），**最后**
/// 才造那个 `awaiting_approval` 的任务（id 排序靠后 ⇒ 一定落在截断之后）。
#[test]
fn the_approval_queue_is_a_subset_of_the_listed_tasks() {
    let manager = seeded();
    // `t0000`…`t0199` 是 `pending`（`is_active` 为假 ⇒ 不进 `active`），所以先造一批
    // **在飞**任务把 `active` 撑到截断线：认领之后转 `in_progress`。
    for index in 0..MAX_BOARD_TASKS {
        let id = format!("t{index:04}");
        manager.create_task(task(&id)).expect("task");
        manager
            .claim_task(&TaskRef::new(TEAM, &id), W1, 1_000)
            .expect("claim");
        manager
            .update_task(
                &TaskRef::new(TEAM, &id),
                W1,
                TeamTaskState::InProgress,
                None,
                None,
                1_100,
            )
            .expect("in_progress");
    }
    // 待批的那一件：id 排在最后 ⇒ 截断之后。
    let last = "t_await";
    manager.create_task(task(last)).expect("task");
    manager
        .claim_task(&TaskRef::new(TEAM, last), W1, 1_000)
        .expect("claim");
    manager
        .update_task(
            &TaskRef::new(TEAM, last),
            W1,
            TeamTaskState::AwaitingApproval,
            None,
            None,
            1_100,
        )
        .expect("awaiting");

    let detail = member_detail(&manager, W1, &NoSessions).expect("detail");
    assert!(detail.tasks_truncated, "前置条件：这一屏必须是被截断的");
    assert_eq!(detail.tasks.len(), MAX_BOARD_TASKS);

    let listed: std::collections::HashSet<&str> =
        detail.tasks.iter().map(|row| row.id.as_str()).collect();
    for row in &detail.awaiting_approval {
        assert!(
            listed.contains(row.id.as_str()),
            "待批队列里有 `tasks` 没有的卡片（`{}`）—— 抽屉会给一个点不开的项",
            row.id
        );
    }
}

/// 抽屉的三个块各来自哪里：花名册**同一行** + 在飞/已完成的**它自己的**任务 + AC5 待批队列。
///
/// 变异验证：把 `tasks` 的 `owner == member_id` 过滤去掉 → 别人的行漏进来，第二条断言变红；
/// 把 `awaiting_approval` 改成「板上所有待批」→ 第三条断言变红。
#[test]
fn a_member_detail_carries_its_row_tasks_and_approval_queue() {
    let manager = seeded_with_member_work();

    // 抽屉与花名册必须看到**同一个**活会话（读接口是同一个）。
    let sessions = FakeSessions::only(W1, "term-w1");
    let detail = member_detail(&manager, W1, &sessions).expect("detail");
    // 花名册那一行与 `team_snapshot` 是**同一份推导**（同一个人不能有两种租约剩余秒）。
    let snapshot = team_snapshot(&manager, TEAM, &sessions).expect("snapshot");
    let row = snapshot
        .members
        .iter()
        .find(|row| row.member_id == W1)
        .expect("w1");
    assert_eq!(&detail.member, row, "详情里的成员行必须是花名册的同一行");
    assert_eq!(
        detail.member.session.terminal_id.as_deref(),
        Some("term-w1")
    );

    let ids: Vec<&str> = detail.tasks.iter().map(|task| task.id.as_str()).collect();
    assert_eq!(
        ids,
        vec!["t_await", "t_live", "t_done"],
        "在飞（按 id）在前、已完成在后；别人的 t_other 不许出现"
    );

    let queue: Vec<&str> = detail
        .awaiting_approval
        .iter()
        .map(|task| task.id.as_str())
        .collect();
    assert_eq!(
        queue,
        vec!["t_await"],
        "AC5 待批队列 = 在飞且 state=awaiting"
    );

    assert!(detail.events.iter().any(|event| event.kind == "claim"));
}

/// 事件过滤**两边都算**：`actor == 成员`（它自己认领/上报）与 `subject == 成员`
/// （队长把它关了、系统判它的信号陈旧）
/// —— 只按 `actor` 过滤时「队长把它关了」会从抽屉里消失。
///
/// 变异验证：把 `member_events` 的过滤改成只按 `actor` → 本用例变红。
#[test]
fn a_member_detail_reads_events_from_both_sides_of_the_audit_row() {
    let manager = seeded();
    // `claim`：actor 是成员，subject 是任务。
    manager.create_task(task("t1")).expect("t1");
    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
        .expect("claim");
    // `close_member`：actor 是队长，**subject 才是成员**（归档成员的唯一审计来源）。
    manager.finish_member_close(W1, 2_000).expect("close w1");

    let detail = member_detail(&manager, W1, &NoSessions).expect("detail");
    let kinds: Vec<&str> = detail
        .events
        .iter()
        .map(|event| event.kind.as_str())
        .collect();
    assert!(
        kinds.contains(&"close_member"),
        "队长关了它这件事必须在它的抽屉里可见：{kinds:?}"
    );
    assert!(
        kinds.contains(&"claim"),
        "它自己认领的任务也要在：{kinds:?}"
    );
    // 「最新在前」：id DESC，所以归档那条排在认领前面。
    assert_eq!(kinds.first().copied(), Some("close_member"), "{kinds:?}");
    // 别人身上发生的事不许串进来。
    let w2 = member_detail(&manager, W2, &NoSessions).expect("w2 detail");
    assert!(w2.events.is_empty(), "{}", w2.events.len());
}

/// 事件流**有界**：超过 [`MAX_MEMBER_EVENTS`] 时只回 50 条 + 置 `events_truncated`，
/// 且留下的是**最新的**那 50 条（不是最老的）。
///
/// 上界在 SQL 里（`LIMIT`）—— 本用例只能钉住「给出来的行数与顺序」，
/// 「没有把全量读进内存」这一半靠代码审查（见 C21 报告的诚实面）。
#[test]
fn a_member_detail_is_bounded_and_flags_it() {
    let manager = seeded();
    manager
        .observe_signal(W1, MemberSignal::TurnCompleted, 1_000)
        .expect("signal");
    // 每一条 `signal` 都会写一条 `subject = 成员` 的审计（走真实写路径，不是手塞行）。
    for tick in 0..MAX_MEMBER_EVENTS {
        let at = i64::try_from(tick).expect("小整数") + 2_000;
        manager
            .observe_signal(W1, MemberSignal::TurnCompleted, at)
            .expect("signal");
    }

    let detail = member_detail(&manager, W1, &NoSessions).expect("detail");
    assert_eq!(detail.events.len(), MAX_MEMBER_EVENTS, "事件流上界必须生效");
    assert!(detail.events_truncated, "截断必须让抽屉知道");
    let newest = detail.events.first().expect("非空").at;
    let oldest = detail.events.last().expect("非空").at;
    assert!(newest > oldest, "最新必须在前：{newest} / {oldest}");

    // 未超限时不得误报（否则「只显示最近 50 条」永远亮着）。
    let small = seeded();
    small
        .observe_signal(W1, MemberSignal::TurnCompleted, 1_000)
        .expect("signal");
    let detail = member_detail(&small, W1, &NoSessions).expect("detail");
    assert!(!detail.events.is_empty());
    assert!(!detail.events_truncated);
}

/// 红线 4：成员详情的载荷**不随成员会话大小增长** —— transcript 永不上行。
///
/// 两条判据，缺一不可：
///
/// 1. 序列化后的字节数 < 2MB（本用例把任务行与事件流都填到上界，模拟“很忙的成员”）；
/// 2. **线上键集恰好是这六个** —— 将来有人往 `MemberDetail` 上挂一个 transcript 字段时，
///    第 1 条可能仍然通过（一条会话可以很小），第 2 条会立刻变红。
///
/// 第 2 条因此是本用例的真正守卫：红线 4 说的是“正文永不过 IPC”，不是“正文通常不大”。
#[test]
fn a_member_detail_never_carries_a_transcript() {
    let manager = seeded();
    for index in 0..=MAX_BOARD_TASKS {
        let id = format!("t{index:04}");
        manager.create_task(task(&id)).expect("task");
        manager
            .claim_task(&TaskRef::new(TEAM, &id), W1, 1_000)
            .expect("claim");
        let at = 1_000 + i64::try_from(index).expect("小整数");
        manager
            .observe_signal(W1, MemberSignal::TurnCompleted, at)
            .expect("signal");
    }

    let detail = member_detail(&manager, W1, &NoSessions).expect("detail");
    let json = serde_json::to_string(&detail).expect("serialize");
    assert!(
        json.len() < 2 * 1024 * 1024,
        "成员详情必须 < 2MB，实际 {} 字节",
        json.len()
    );

    let value: serde_json::Value = serde_json::from_str(&json).expect("json");
    let mut keys: Vec<&str> = value
        .as_object()
        .expect("object")
        .keys()
        .map(String::as_str)
        .collect();
    keys.sort_unstable();
    assert_eq!(
        keys,
        [
            "awaitingApproval",
            "events",
            "eventsTruncated",
            "member",
            "tasks",
            "tasksTruncated",
        ],
        "成员详情的线上键集变了：新增字段必须问一句「它会不会带正文」"
    );
}

/// 任务行也有上界 + 截断标记（红线 4）：脚本化的队长可以给一个人派几百个任务。
#[test]
fn a_member_detail_bounds_its_task_rows() {
    let manager = seeded();
    for index in 0..=MAX_BOARD_TASKS {
        let id = format!("t{index:04}");
        manager.create_task(task(&id)).expect("task");
        manager
            .claim_task(&TaskRef::new(TEAM, &id), W1, 1_000)
            .expect("claim");
        manager
            .update_task(
                &TaskRef::new(TEAM, &id),
                W1,
                TeamTaskState::Done,
                None,
                None,
                1_100,
            )
            .expect("done");
    }

    let detail = member_detail(&manager, W1, &NoSessions).expect("detail");
    assert_eq!(detail.tasks.len(), MAX_BOARD_TASKS);
    assert!(detail.tasks_truncated, "截断必须能说出来");
}

/// 未知成员 → `NotFound`，可读信息里带 id。
#[test]
fn an_unknown_member_detail_is_not_found() {
    let manager = seeded();
    let err = member_detail(&manager, "w404@tm_1", &NoSessions).expect_err("未知成员");
    assert!(matches!(err, AppError::NotFound(_)), "{err:?}");
    assert!(err.to_string().contains("w404@tm_1"), "{err}");
}

// ───────────────────────────────────────────────────────────────
// `team_list`（重启后重开自己的队 / 关队前的清点）
// ───────────────────────────────────────────────────────────────

/// 一个只有团队行的内存库（`created_at` 可指定）。
fn with_teams(teams: &[(&str, i64)]) -> TeamManager {
    let manager = TeamManager::new(TeamStore::open_in_memory().expect("in-memory store"));
    for (id, created_at) in teams {
        manager
            .create_team(Team {
                created_at: *created_at,
                ..fixture_team(id)
            })
            .expect("team");
    }
    manager
}

/// 排序：`created_at` 倒序（最近的队在最上面）。
#[test]
fn the_team_list_is_newest_first() {
    let manager = with_teams(&[("tm_a", 1_000), ("tm_c", 3_000), ("tm_b", 2_000)]);
    let list = list_teams(&manager);
    let ids: Vec<&str> = list
        .teams
        .iter()
        .map(|team| team.team_id.as_str())
        .collect();
    assert_eq!(ids, vec!["tm_c", "tm_b", "tm_a"]);
    assert!(!list.truncated);
}

/// 同毫秒建队时按 id 升序 —— 排序必须**稳定**，否则面板每次重取都换一个顺序。
#[test]
fn teams_created_in_the_same_millisecond_are_tied_by_id() {
    let manager = with_teams(&[("tm_b", 5_000), ("tm_a", 5_000)]);
    let ids: Vec<String> = list_teams(&manager)
        .teams
        .into_iter()
        .map(|team| team.team_id)
        .collect();
    assert_eq!(ids, vec!["tm_a".to_owned(), "tm_b".to_owned()]);
}

/// 空库 → 空数组（不是错误）。
#[test]
fn an_empty_store_lists_no_teams_and_no_truncation() {
    let manager = with_teams(&[]);
    let list = list_teams(&manager);
    assert!(list.teams.is_empty());
    assert!(!list.truncated);
}

/// 红线 4：列表必须有界 —— 超过 [`MAX_LISTED_TEAMS`] 时截断并置 `truncated`。
///
/// 变异验证：删掉 `take(MAX_LISTED_TEAMS)` 或删掉 `truncated` 的计算时本用例变红。
#[test]
fn the_team_list_is_bounded_and_flagged() {
    let over = MAX_LISTED_TEAMS + 5;
    let teams: Vec<(String, i64)> = (0..over)
        .map(|index| {
            let offset = i64::try_from(index).expect("测试用的团队数远小于 i64::MAX");
            (format!("tm_{index:03}"), 1_000 + offset)
        })
        .collect();
    let refs: Vec<(&str, i64)> = teams
        .iter()
        .map(|(id, created_at)| (id.as_str(), *created_at))
        .collect();
    let manager = with_teams(&refs);

    let list = list_teams(&manager);
    assert_eq!(list.teams.len(), MAX_LISTED_TEAMS);
    assert!(list.truncated, "被截断时必须能说出来");
    // 留下的是**最近的**那 50 个（倒序取前 50）。
    assert_eq!(
        list.teams[0].team_id,
        format!("tm_{:03}", over - 1),
        "第一个必须是最新的队"
    );
    assert_eq!(
        list.teams[MAX_LISTED_TEAMS - 1].team_id,
        format!("tm_{:03}", over - MAX_LISTED_TEAMS)
    );
}

/// 红线 4：角色库同样必须有界 —— 行数超过 [`MAX_LISTED_ROLES`] 时截断并置 `truncated`。
///
/// 「单行有界」不等于「载荷有界」：单条预设已被 `validate_role` 限住长度，但行数由
/// 用户自建、只增不减。变异验证：删掉 `take(MAX_LISTED_ROLES)` 或 `truncated` 的计算
/// 时本用例变红。
#[test]
fn the_role_list_is_bounded_and_flagged() {
    let manager = seeded();
    let over = MAX_LISTED_ROLES + 5;
    for index in 0..over {
        manager
            .save_role(crate::agent::team::types::RolePreset {
                name: format!("role-{index:03}"),
                preamble: "p".into(),
                cli_preference: None,
                approval_policy: None,
                default_workspace: None,
                created_at: i64::try_from(index).expect("测试用的角色数远小于 i64::MAX"),
            })
            .expect("seed role");
    }

    let list = list_roles(&manager);
    assert_eq!(list.roles.len(), MAX_LISTED_ROLES);
    assert!(list.truncated, "被截断时必须能说出来");
    // 截断保留的是**最早创建**的前 N 条（manager 的稳定序：created_at 再 name）。
    assert_eq!(list.roles[0].name, "role-000");
    assert_eq!(list.roles[MAX_LISTED_ROLES - 1].name, "role-199");
}

/// 未截断时 `truncated` 为 false（不能恒 true：那会让提示永远挂着）。
#[test]
fn a_small_role_list_is_not_flagged_as_truncated() {
    let manager = seeded();
    manager
        .save_role(crate::agent::team::types::RolePreset {
            name: "研究员".into(),
            preamble: "R".into(),
            cli_preference: None,
            approval_policy: None,
            default_workspace: None,
            created_at: 1,
        })
        .expect("seed role");

    let list = list_roles(&manager);
    assert_eq!(list.roles.len(), 1);
    assert!(!list.truncated);
}

/// 一条摘要的字段口径：成员数**不含队长、含已 `Offline` 的成员**；任务三计数同板视图。
///
/// 为什么已关闭的成员仍计入：那个数字也是 `team_options` 的「还能加几个」与
/// `team_spawn` 的上限判据 —— 两个口径不一致时，偏差只在「刚好卡在上限」时显形。
#[test]
fn a_summary_counts_members_and_tasks_like_the_board_does() {
    let manager = seeded();
    manager.create_task(task("t1")).expect("t1");
    manager.create_task(task("t2")).expect("t2");
    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
        .expect("claim");
    manager
        .update_task(
            &TaskRef::new(TEAM, "t1"),
            W1,
            TeamTaskState::Done,
            None,
            None,
            2_000,
        )
        .expect("done");
    manager
        .observe_signal(W2, MemberSignal::Exited, 3_000)
        .expect("dead");

    let list = list_teams(&manager);
    let summary = &list.teams[0];
    assert_eq!(summary.team_id, TEAM);
    assert_eq!(summary.name, "T");
    assert_eq!(summary.state, TeamState::Open);
    assert_eq!(summary.sealed_at, None);
    assert_eq!(summary.lead_agent_id, "claude-code");
    assert_eq!(
        summary.member_count, 2,
        "不含队长；已 Offline 的成员仍占名额（与上限判据同源）"
    );
    assert_eq!(summary.task_total, 2);
    assert_eq!(summary.task_done, 1);
    assert_eq!(summary.task_open, 1);
    assert!(
        summary.project_path.is_absolute(),
        "团队根必须是绝对路径：{:?}",
        summary.project_path
    );
}

/// 封存后的队仍会出现在列表里，带 `sealed_at`（面板据此显示「已归档」而不是「当前」）。
#[test]
fn a_sealed_team_is_still_listed_with_its_sealed_at() {
    let manager = seeded();
    manager.begin_team_close(TEAM, 1_000).expect("begin");
    for member_id in [W1, W2] {
        manager
            .finish_member_close(member_id, 1_000)
            .expect("close");
    }
    manager.finish_team_close(TEAM, 2_000).expect("seal");

    let summary = &list_teams(&manager).teams[0];
    assert_eq!(summary.state, TeamState::Sealed);
    assert_eq!(summary.sealed_at, Some(2_000));
}
