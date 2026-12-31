//! 上报类**合并写**：标题 / 可见性 / 用户提交 / 会话改绑，以及它们共用的纯变换。

use std::sync::atomic::Ordering;

use super::identity::matches_native_session;
use super::tab_state::{refresh_line_projection, upgrade_tab_title};
use super::transition::{line_has_ended, mark_entry_user_activity};
use crate::live_sessions::entry::{SessionEntry, SessionState, TitleSource};
use crate::live_sessions::title;

/// 升级条目的标题，返回「是否真的改了」。
///
/// **标题的唯一写入点**。规则集中在这里：准入（`title::admit`，什么不配）、截断、
/// 单调升级（`title::should_upgrade`，谁能覆盖谁）、同值不写。调用方只决定
/// 「何时尝试」而不复述规则。
/// 换会话：同一个 PTY（同一行）里 CLI 换了一条会话（`new` / `/new` / resume 到别的文件）。
///
/// 「哪些字段属于会话」是这里的判据 —— 属于会话的必须一起换，属于行的不能动：
///
/// | 字段 | 层 | 处理 |
/// | --- | --- | --- |
/// | `native_session_id` | 会话 | 改成新的（`--resume` 的目标）|
/// | `title` / `title_source` | 会话 | 回落到构造态（空串 + `Placeholder`），`User` 除外 |
/// | `turn` / `observations` | 会话 | 清零（旧会话的坐标不得算进新会话）|
/// | `state` | 会话 | `Unverified`（没有观察 ⇒ 不知道）；终态行不复活 |
/// | `has_user_input` / `turn_count` / `workspace` | 行 | 不动（用户用过这个终端；历史计数属于行）|
///
/// # 为什么清标题是「回到构造态」而不是第二个文本写点
///
/// 空串 + `Placeholder` **就是** [`SessionEntry::new`] 的不变量形状，因此这里不是「再写一个
/// 标题」，而是「这条会话没有名字了」。`upgrade_title` 仍是唯一的**文本**写点。
///
/// 顺序契约：本函数必须在同一个上报的标题解析**之前**被调用（`wiring::hooks::project`）。
/// 否则 `Prompt` 的「只命名一次」闸门读到旧标题，换会话后永远拿不到新名字 —— claude /
/// codebuddy / qoder 的主题唯一来源就是 `UserPromptSubmit.prompt`，它们会永久哑掉。
pub(super) fn rebind_conversation(entry: &mut SessionEntry, native_session_id: &str) {
    entry.native_session_id = Some(native_session_id.to_string());
    if !title::survives_conversation_switch(entry.title_source) {
        entry.title.clear();
        entry.title_source = TitleSource::Placeholder;
    }
    entry.turn = 0;
    entry.observations.clear();
    // 终态吸收：关掉的 tab 里 CLI 已经不再写 hook，这里不复活它。
    if !entry.state.is_terminal() {
        entry.state = SessionState::Unverified;
    }
    // 不在此刷新 `updated_at`：随后 `report_authoritative` 的运行信号若推进状态会自行刷新。
}

pub(super) fn upgrade_title(entry: &mut SessionEntry, source: TitleSource, text: &str) -> bool {
    let Some(title) = title::admit(source, text, entry.agent_id.as_deref()) else {
        // 只在「这条会话还没有任何名字」时记一笔：那正是排障「为什么侧栏没名字」
        // 的场景；已有标题时噪声是常态，逐帧记会把日志刷成噪声。
        if entry.title.is_empty() {
            log::debug!(
                "[live_sessions] title candidate rejected ({source:?}): {:?}",
                text.chars().take(32).collect::<String>()
            );
        }
        return false;
    };
    if !title::should_upgrade(entry.title_source, source) {
        return false;
    }
    if entry.title == title && entry.title_source == source {
        return false;
    }
    entry.title = title;
    entry.title_source = source;
    true
}

use super::core::Registry;

impl Registry {
    /// 标题升级与（可选）可见性置位的**合并写**。
    ///
    /// 用户提交、权威 hook 与 chat 首次 Engage 已各自收敛到更明确的入口；本方法
    /// 继续承载 CLI 纯信息事件与显式标题上报。所有入口共用 [`title::should_upgrade`]
    /// 这一份升级规则。
    ///
    /// - `title = None`：只置位（`engage`）或什么都不做；
    /// - `engage = false`：只升级标题（CLI 的纯信息类事件）。
    ///
    /// **打开 tab 不调用** —— PTY / 静默会话的创建不是「用户在用它」。
    /// 未知会话 `false`（不建条目）。
    pub fn report(
        &self,
        session_id: &str,
        title: Option<(TitleSource, &str)>,
        engage: bool,
    ) -> bool {
        let applied = self.mutate(session_id, |entry| {
            let mut changed = false;
            if let Some((source, text)) = title {
                // tab 模式下行级标题只由 `refresh_line_projection` 投影；`report` 不携带
                // 目标 tab 身份，非 User 标题不得绕过投影直接改写行级字段。
                if !entry.has_tabs() || source == TitleSource::User {
                    changed |= upgrade_title(entry, source, text);
                }
            }
            if engage && !entry.has_user_input {
                entry.has_user_input = true;
                changed = true;
            }
            changed
        });
        self.finish(session_id, applied, "report")
    }

    /// 用户提交输入的**唯一合并写**：置位已使用 + 开启新一轮（上一轮的结论随之作废），
    /// 并在**尚无真标题**时用 `Prompt` 命名。
    ///
    /// 首次输入既要成为标题素材，也要让会话立刻可见；后续输入只需要把已完成的会话
    /// 重新推回活跃态。两者共用本入口，避免调用方在多个锁之间拼状态。
    ///
    /// **只有尚无真标题时**才用 `Prompt` 命名。后续提交即使携带了不同的命令文本，
    /// 也不能把会话名改掉（用户用侧栏识别会话，改名必须只来自显式改名或更强的来源）。
    ///
    /// 空白行仍是**一次用户提交**（审批界面可能只按 Enter），只是不作为标题素材。
    ///
    /// 这是**通用**原语：调用方负责「这串文本是不是会话主题」。终端字节流走
    /// [`Registry::report_terminal_input`]，那里才有「agent 终端不得命名」的裁决。
    pub fn report_user_input(&self, session_id: &str, title: &str) -> bool {
        let applied = self.mutate(session_id, |entry| {
            if line_has_ended(entry) {
                return false;
            }
            let mut changed = false;
            if !entry.has_tabs() && !entry.has_real_title() {
                changed |= upgrade_title(entry, TitleSource::Prompt, title);
            }
            changed |= mark_entry_user_activity(entry);
            changed
        });
        self.finish(session_id, applied, "report_user_input")
    }

    /// 终端字节流上报的用户提交 —— **这个通道的裁决只在这里**。
    ///
    /// `report_user_input` 是通用原语，由调用方决定「这串文本是不是会话主题」；
    /// 终端这条通道的答案由会话自己的登记事实给出：
    ///
    /// | 会话 | 这行能不能当标题 | 轮次边界 | 理由 |
    /// | --- | --- | --- | --- |
    /// | 纯 shell（`agent_id = None`） | **能** | **是** | 没有 hook / conversation 缓存，Enter 是唯一来源 |
    /// | agent 终端（`agent_id = Some`） | **不能** | **否** | TUI 面板输入混在里面；回合边界归 hook / CLI 自报 |
    ///
    /// agent 终端的 Enter 只置 `has_user_input`（可见性）：回合进行中也会收到 Enter
    /// （排队消息 / 权限弹窗确认 / 空回车），把它当「新一轮开始」会清掉本轮唯一的
    /// `Running` 观察 —— 状态掉到 `Unverified`，侧栏绿点消失，直到本轮 `Stop` 才恢复。
    ///
    /// 放在注册表而不是命令层（红线 6）：判据要读 `agent_id`，而它在条目里；放外面就成了
    /// 「命令层持有一条只有本域才懂规则的副本」，下一个调用方必然会绕过去。
    ///
    /// # 顺序契约：先升级身份，再裁决
    ///
    /// 这一行可能**启动**了一个 agent（用户手敲 `claude`），而升级会改变上表的结论。
    /// 反过来的话，这一行会先以 `Prompt` 命名成 `claude` —— 那是自动来源里能被同类覆盖的
    /// 最低真标题档，对没有 hook 的 agent 意味着**永久**叫 `claude`（R4 要消灭的形态）。
    ///
    /// `resolve` 必须在**取注册表锁之前**调用：端口内部会锁 `AgentManager`，在 `mutate`
    /// 闭包里调它就把两把锁嵌套起来（锁序由调用点决定 = 未来死锁的形状）。
    ///
    /// # 身份定了就不必再问（热路径）
    ///
    /// 这条入口挂在**用户每次提交**上（`createUserActivityReporter`），而 agent TUI 里
    /// 每发一条消息都走一次。身份是**一次性且单向**的（升级后不会再变），所以先问一句
    /// 「这一行已经有 agent 了吗」就能省掉一次全局锁 + 一张表的线性扫描。
    /// 两次锁获取**不嵌套**：先注册表锁、放掉，再端口锁。
    pub fn report_terminal_input(&self, session_id: &str, line: &str) -> bool {
        // ① 先问身份是否已定（廉价读）—— 定了就不必再解析。
        // ② 锁外解析：端口只回答「这一行启动的是哪个 agent」，不碰注册表。
        let promoted = !self.session_has_agent(session_id)
            && self
                .agent_commands
                .resolve(line)
                .is_some_and(|agent_id| self.promote_agent_identity(session_id, &agent_id));
        let seq = self.input_seq.fetch_add(1, Ordering::SeqCst) + 1;
        let agent_id = self
            .mutate(session_id, |entry| {
                if !line_has_ended(entry) {
                    entry.last_input_seq = seq;
                }
                entry.agent_id.clone()
            })
            .flatten();
        // ③ 身份已定，再按上表裁决：纯 shell 走轮次边界（可命名），agent 终端只置可见性。
        let applied = match agent_id {
            // 纯 shell：这一行就是「这条会话在干什么」。`admit` 仍会拒掉斜杠命令 / 纯符号。
            None => self.report_user_input(session_id, line),
            // agent 终端：Enter 只置可见性，不翻轮、不清观察、不改状态、不写标题。
            Some(_) => self.report_agent_terminal_input(session_id),
        };
        // 升级本身是一次可见变化（图标 / 身份），即使这一次提交没改名也得让调用方发事件。
        applied || promoted
    }

    /// agent 终端的终端 Enter：**只置 `has_user_input`**（可见性），不碰轮次 / 观察 / 状态 / 标题，
    /// 也不刷新 `updated_at`（运行信号到达时才刷新）。
    ///
    /// 终态行（`line_has_ended`）与已置位（`has_user_input`）都短路返回 `false`：后者
    /// 顺带消掉 agent TUI 每次 Enter 的版本抖动与一次 SQLite 写。
    fn report_agent_terminal_input(&self, session_id: &str) -> bool {
        let applied = self.mutate(session_id, |entry| {
            if line_has_ended(entry) || entry.has_user_input {
                return false;
            }
            entry.has_user_input = true;
            true
        });
        self.finish(session_id, applied, "report_agent_terminal_input")
    }

    /// chat 首次 Engage / 补标题的入口（`Silent → Turn`、续聊主链路）。
    ///
    /// - 未置位 ⇒ 置位并按**升序**写入候选（强的自然覆盖弱的）；
    /// - 已置位但**还没有真标题** ⇒ 允许补一次标题（hook 的纯语义事件可能先置位）；
    /// - 已置位且已有标题 ⇒ 什么也不写（续聊不改名、侧栏不闪）。
    ///
    /// `titles` 按**质量升序**给（`Prompt` 在前、`Native` 在后）：顺序即语义，
    /// 「取最强候选」不再需要一个单独的 `pick` —— 它就是 `should_upgrade` 在空条目上的特例。
    ///
    /// 门控在锁内，避免「先读 has_user_input、再写标题」之间的竞态。
    pub fn report_first(&self, session_id: &str, titles: &[(TitleSource, &str)]) -> bool {
        let applied = self.mutate(session_id, |entry| {
            if entry.has_user_input && (titles.is_empty() || entry.has_real_title()) {
                return false;
            }
            let mut changed = false;
            for &(source, text) in titles {
                changed |= upgrade_title(entry, source, text);
            }
            if !entry.has_user_input {
                entry.has_user_input = true;
                changed = true;
            }
            changed
        });
        self.finish(session_id, applied, "report_first")
    }

    /// 尝试升级标题（`should_upgrade` 把关：同级可覆盖，弱级永不覆盖强级）。
    ///
    /// 空白候选直接忽略（不把标题改成空串）；未知会话 `false` + `log::debug!`。
    /// 与「用过」的置位无关 —— 终端 / CLI 的后续标题更新走这里，不经过 [`Registry::report`]。
    pub fn set_title(&self, session_id: &str, source: TitleSource, text: &str) -> bool {
        let applied = self.mutate(session_id, |entry| {
            // tab 模式下非 User 标题只能来自 tab 事件 / 行级投影，禁止绕过
            // `refresh_line_projection` 直接改写行标题。
            if entry.has_tabs() && source != TitleSource::User {
                return false;
            }
            if !upgrade_title(entry, source, text) {
                return false;
            }
            true
        });
        self.finish(session_id, applied, "set_title")
    }

    /// 按 `(agent_id, native_session_id)` 更新存活行的标题（conversation 标题观察回调）。
    ///
    /// 复用 `upgrade_title` / `upgrade_tab_title` 准入与覆盖序：`User` 与非 tab 行走行级，
    /// tab 行只改已存在的目标 tab（不 `ensure_tab` 造幽灵 tab、不刷 `last_activity_at`、
    /// 不改 `active_tab`）。同一 native id 同时绑在多条存活行时全部同步，已结束行忽略。
    pub fn set_title_for_native(
        &self,
        agent_id: &str,
        native_session_id: &str,
        source: TitleSource,
        text: &str,
    ) -> bool {
        let agent_id = agent_id.trim();
        let native_id = native_session_id.trim();
        if agent_id.is_empty() || native_id.is_empty() {
            return false;
        }
        let changed = {
            let mut sessions = self.guard();
            let mut changed = Vec::new();
            for (id, entry) in sessions.iter_mut() {
                if line_has_ended(entry) || !matches_native_session(entry, agent_id, native_id) {
                    continue;
                }
                if !entry.has_tabs() || source == TitleSource::User {
                    if upgrade_title(entry, source, text) {
                        changed.push(id.clone());
                    }
                } else if let Some(tab) = entry.tabs.get_mut(native_id) {
                    let tab_changed = upgrade_tab_title(tab, Some(agent_id), source, text);
                    let projection_changed = refresh_line_projection(entry);
                    if projection_changed
                        || (tab_changed && entry.active_tab.as_deref() == Some(native_id))
                    {
                        changed.push(id.clone());
                    }
                }
            }
            changed
        };
        self.finish_batch(&changed)
    }
}
