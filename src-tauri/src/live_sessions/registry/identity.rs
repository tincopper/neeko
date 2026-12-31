//! 身份域：`agent_id` 的一次性升级、`native_session_id` 的记录 / 改绑与匹配。

use super::report::rebind_conversation;
use super::transition::arbitrated_state;
use crate::live_sessions::entry::{SessionEntry, SessionKind, TitleSource};
use crate::live_sessions::evidence::Source;
use crate::live_sessions::log_id;
use crate::live_sessions::title;

/// 一条 hook 上报的**权威性**：它能否改写这条会话的身份。
///
/// 身份指 `--resume` 的目标（`native_session_id`）与它附带的标题 / 轮次坐标。
/// 分两档而不是用 `bool`，因为调用点写出 `Authoritative` 比写 `true` 更难误解，
/// 而「哪些事件算权威」的答案只有一处（`wiring::hooks::authoritative_signal`）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ReportAuthority {
    /// 纯信息事件（只带标题）：可以命名，但**不得**换掉这条会话的身份。
    ///
    /// 子 agent 的上报可能是这种形状 —— 拿它改绑就会把父行指到子会话（第 39 轮事故）。
    Informational,
    /// 语义权威事件（回合边界 / 审批 / 失败）：携带的是 CLI 对**当前**会话的自述。
    Authoritative,
}

impl ReportAuthority {
    /// 这条上报是否允许改绑会话身份。
    #[must_use]
    pub const fn allows_rebind(self) -> bool {
        matches!(self, Self::Authoritative)
    }
}

/// 原生会话 id 的写入结果（`Rebound` 是本任务新增的事实：CLI 在同一 PTY 内换了会话）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NativeIdOutcome {
    /// 会话未知：什么都没写，也不建条目。
    Unknown,
    /// 上报的 id 是空白：没有身份信息，忽略。
    Blank,
    /// 与已记录的 id 相同：纯噪声，零写入。
    Unchanged,
    /// 首次记录（`None → Some`）：落盘但不 bump（UI 上没有可见变化）。
    Recorded,
    /// **换会话**：CLI 在同一个 PTY 里换了会话（`new` / `/new` / resume 到别的文件）。
    /// id 与标题、轮次坐标一起改，并 bump（`native_session_id` 在 wire 上，前端要重拉）。
    Rebound,
    /// 与已记录的 id 不同，但这条上报不是权威事件 ⇒ 拒绝改绑（保留旧身份）。
    Rejected,
}

/// 条目是否归属 `(agent_id, native_id)`（行级原生 id 或任一 tab key）。
pub(super) fn matches_native_session(
    entry: &SessionEntry,
    agent_id: &str,
    native_id: &str,
) -> bool {
    entry.agent_id.as_deref() == Some(agent_id)
        && (entry.native_session_id.as_deref() == Some(native_id)
            || entry.tabs.contains_key(native_id))
}

use super::core::Registry;

impl Registry {
    /// 把一条**纯 shell** 终端的身份升级成某个 agent（`None → Some`，一次性）。
    ///
    /// # 为什么身份可以升级
    ///
    /// `agent_id` 原先只在建 PTY 时被写入一次（前端显式传参）。但用户在纯 shell 里手敲
    /// `claude` 也是真实用法，而它整条落在判据之外：图标是终端、行文本被当标题、点行不走
    /// `--resume`、字节与前台推断还在为一个 agent TUI 说话。
    ///
    /// # 为什么是粘性的（不回退）
    ///
    /// 我们没有可靠的「agent 进程已退出」事实（前台回到 shell ≠ 进程退出；`turn_completed`
    /// 是回合结束，不是进程退出）。回退会让状态推断在 agent 跑着时复活（光标闪烁 ⇒ 永久
    /// 运行中）。语义是「这个终端是用来跑 Claude 的」—— 要回到纯 shell 语义就新开终端。
    ///
    /// # 一次原子转移
    ///
    /// 写 `agent_id` → 丢掉本轮的 `Source::Activity` 观察 → **重新仲裁** `state` → 清掉
    /// 纯 shell 命令文本冒充的标题（不刷新 `updated_at`：身份升级不是运行活动）。
    ///
    /// 第三步是 `state` 不变量的第三个执行点（前两个是 `mark_entry_user_activity` 与
    /// `revoke_activity`）：升级前纯 shell 的字节推断可能刚写下 `{Running, Activity}`，而升级后
    /// `revoke_activity` 已被守卫拦住 ⇒ 不在这里删掉，它就是一条**永远没人能推翻的
    /// Running**（`live-sessions-state.md` §12）。
    ///
    /// 只丢 `Activity`：hook / CLI 的结论不依赖会话形态，仍然作数。
    ///
    /// # 为什么标题也要回落（`title::survives_agent_promotion`）
    ///
    /// 升级前纯 shell 行上的 `Prompt` 标题是**命令文本**（`ls` / `npm test`）。不清掉它，
    /// 侧栏会得到「Claude 图标 + 标题 `npm test`」—— 上一次 shell 命令冒充 agent 会话。
    /// `User`（用户亲手写的名字）与 `Native`（CLI 自述）都留：它们与「这一行是什么」无关。
    /// 代价与 PRD 取舍 1 同向：清掉之后该行要等 agent 自己的标题才会重新进侧栏。
    ///
    /// # 拒绝矩阵
    ///
    /// 未知会话 / `kind != Terminal` / 已是 agent / `state.is_terminal()` ⇒ `false`，
    /// **零写入**（不 bump、不落盘）。重复提交同一行命令因此不会让版本号抖动。
    pub(crate) fn promote_agent_identity(&self, session_id: &str, agent_id: &str) -> bool {
        let agent_id = agent_id.trim();
        if agent_id.is_empty() {
            return false;
        }
        let applied = self.mutate(session_id, |entry| {
            // 一次性 + 单向：已是 agent 的行不改判（团队会话 / agent tab 的身份不得被用户
            // 输入改写），终止态的行不复活（与 `report_user_input` 同一条短路）。
            //
            // `kind` 也是判据（PRD R1：只对**终端**会话生效）：chat 行的身份来自它的
            // `AgentChat` 启动配置，用户敲字不能把它改写成另一个 CLI。今天 chat 行恒带
            // `agent_id`（上一行就会拦住），这条是**防御**：让「身份从哪来」的答案是
            // 类型/形态事实，而不是「恰好没有那条调用路径」。
            if entry.kind != SessionKind::Terminal
                || entry.agent_id.is_some()
                || entry.state.is_terminal()
                || entry.has_tabs()
            {
                return false;
            }
            entry.agent_id = Some(agent_id.to_string());
            // 纯 shell 行上的 `Prompt` 是命令文本，不是 agent 会话的主题。
            if !title::survives_agent_promotion(entry.title_source) {
                entry.title.clear();
                entry.title_source = TitleSource::Placeholder;
            }
            entry.observations.retain(|o| o.source != Source::Activity);
            // `state` 恒等于 `arbitrate(observations, turn)`：改了观察就必须重新仲裁。
            entry.state = arbitrated_state(&entry.observations, entry.turn);
            true
        });
        self.finish(session_id, applied, "promote_agent_identity")
    }

    /// 记录 agent 侧的原生会话 id（hook 上报携带），并把「CLI 换了会话」识别为一次转移。
    ///
    /// 各种情形各有结论（返回值即事实，调用方只需要记日志 / 计数）：
    ///
    /// | 已记录 | 上报 | 结论 |
    /// | --- | --- | --- |
    /// | 无 | 任意 | `Unchanged` / `Blank`：不写 |
    /// | `None` | 非空 | `Recorded`：落盘，**不 bump**（UI 没变化） |
    /// | 同一个 id | 非空 | `Unchanged`：零写入 |
    /// | 不同 id | 非空，**权威** | `Rebound`：换 id + 标题回落 + 轮次清零，落盘并 bump |
    /// | 不同 id | 非空，**信息** | `Rejected`：保留旧身份（子会话不得改写父行） |
    ///
    /// # 为什么不是 first-writer-wins（旧实现）
    ///
    /// 旧注释写着「CLI 的同一条会话后续 hook 上报里 native id 不会变」—— 它把**行**当成了
    /// **会话**。CLI 内 `new` / `/new` 恰好相反：同一个 PTY（同一行）里换一条会话。冻住 id
    /// 的后果是这一行永远指着第一个会话：点行恢复执行 `--resume <旧 id>`（现象 A）。
    ///
    /// # 为什么不是「总是覆盖」
    ///
    /// 子 agent 的上报带着它自己的 session id，无条件覆盖会把父行的身份带走
    /// （`agent-chat-transports.md` 第 39 轮的实测）。子会话门修在模板侧，而模板是数据 ——
    /// 注册表不能假设数据永远对，所以改绑有门槛：只认权威事件。
    ///
    /// # 为什么不 bump 改成 bump
    ///
    /// `native_session_id` **在 wire 上**（`SessionView`），前端拿它铸 conversation 定位键
    /// （`conversationIdOf`，任务面板用）。改绑换了标题与定位键，不 bump 就会让前端继续
    /// 拿着旧会话去查上下文 —— 现象 A 在另一条通道上的复现。
    pub fn record_native_session_id(
        &self,
        session_id: &str,
        native_session_id: &str,
        authority: ReportAuthority,
    ) -> NativeIdOutcome {
        let native_session_id = native_session_id.trim();
        if native_session_id.is_empty() {
            return NativeIdOutcome::Blank;
        }
        // 锁内只做 map 操作与克隆（红线 3 口径）；落盘与日志一律在锁外。
        //
        // 只有「被拒绝 / 改绑」两条日志分支需要旧 id，故 `previous` 只在这两处克隆 ——
        // 稳态路径（`Unchanged`，每回合数次）不付这份分配。
        let (outcome, previous) = {
            let mut sessions = self.guard();
            let Some(entry) = sessions.get_mut(session_id) else {
                return NativeIdOutcome::Unknown;
            };
            // 进入 tab 模式后行级 native id 只由 active tab 投影维护（refresh_line_projection），
            // 迟到的单会话写入不得改绑行身份。
            if entry.has_tabs() {
                (NativeIdOutcome::Rejected, entry.native_session_id.clone())
            } else {
                match entry.native_session_id.as_deref() {
                    Some(current) if current == native_session_id => {
                        (NativeIdOutcome::Unchanged, None)
                    }
                    None => {
                        entry.native_session_id = Some(native_session_id.to_string());
                        (NativeIdOutcome::Recorded, None)
                    }
                    Some(current) if !authority.allows_rebind() => {
                        (NativeIdOutcome::Rejected, Some(current.to_string()))
                    }
                    Some(current) => {
                        let previous = current.to_string();
                        rebind_conversation(entry, native_session_id);
                        (NativeIdOutcome::Rebound, Some(previous))
                    }
                }
            }
        };
        match outcome {
            NativeIdOutcome::Unknown => {
                log::debug!("[live_sessions] native id for unknown session: {session_id}");
            }
            NativeIdOutcome::Rejected => {
                // 排障面：这条上报**想**换身份但不够权威（子会话 / 旧模板）。
                log::debug!(
                    "[live_sessions] informational report cannot rebind {}: {:?} → {}",
                    log_id::short(session_id),
                    previous.as_deref(),
                    log_id::short(native_session_id)
                );
            }
            NativeIdOutcome::Rebound => {
                log::info!(
                    "[live_sessions] {} switched conversation {:?} → {}",
                    log_id::short(session_id),
                    previous.as_deref(),
                    log_id::short(native_session_id)
                );
                self.bump();
                self.persist_entry(session_id);
            }
            NativeIdOutcome::Recorded => {
                // 落盘（闸门内重读最新快照）：重启后 `--resume` 的唯一依据。
                self.persist_entry(session_id);
            }
            NativeIdOutcome::Blank | NativeIdOutcome::Unchanged => {}
        }
        outcome
    }
}
