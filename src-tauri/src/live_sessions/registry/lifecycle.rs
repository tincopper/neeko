//! 条目的**创建 / 摘除 / 恢复 / 搬迁**：谁存在、住在哪个单元地址。
//!
//! 与 [`super::signals`] 的分工：本模块改「表里有哪些行」，那条路只改「一行说了什么」。

use std::sync::atomic::Ordering;

use super::core::Registry;
use super::report::upgrade_title;

use crate::agent::chat::session_store::ResumeCursor;
use crate::common::git::WorkspaceSession;
use crate::live_sessions::cursor::dedupe_restorable;
use crate::live_sessions::entry::SessionEntry;

impl Registry {
    /// 登记一条会话，返回「是否新增」（`false` = 覆盖了同 id 的既有条目）。
    ///
    /// 重复 id 只 `log::warn!` 并覆盖，绝不 panic：会话 id 撞车是上游缺陷，但把它
    /// 变成崩溃只会让整个注册表不可用。
    pub fn register(&self, entry: SessionEntry) -> bool {
        let session_id = entry.session_id.clone();
        let duplicate = {
            let mut sessions = self.guard();
            let duplicate = sessions.contains_key(&session_id);
            sessions.insert(session_id.clone(), entry);
            duplicate
        };
        if duplicate {
            log::warn!("[live_sessions] duplicate session id registered, overriding: {session_id}");
        }
        self.bump();
        self.persist_entry(&session_id);
        !duplicate
    }

    /// 只在会话**尚未登记**时登记，返回「是否新增」（`false` = 已存在，**什么都没写**）。
    ///
    /// 与 [`Registry::register`] 的差别有两个：不覆盖既有条目、不为重复 id 记 warn 也不 bump。
    /// 「登记 = 首次出现」这条判据只在锁内成立一次 —— 判据与写入必须同一个临界区，
    /// 否则 `contains` 之后、`register` 之前插进来的条目会被静默覆盖。
    pub fn register_if_absent(&self, entry: SessionEntry) -> bool {
        let session_id = entry.session_id.clone();
        {
            let mut sessions = self.guard();
            if sessions.contains_key(&session_id) {
                return false;
            }
            sessions.insert(session_id.clone(), entry);
        }
        self.bump();
        self.persist_entry(&session_id);
        true
    }

    /// 前端写回的「surface 事实」：**只接受有 tab 承载的会话**。
    ///
    /// 载荷语义（调用方契约）：每条 `(session_id, docked_only)` 都是「这条会话此刻被某个
    /// tab 承载，且是否只由右侧 dock 承载」。**没有出现在载荷里的会话保持上次的值** ——
    /// 于是关闭中心 tab 仍留下可点回的恢复行（`false`），关闭 dock tab 仍保持隐藏（`true`），
    /// 而启动期空载荷不会把库里的标记擦掉。
    ///
    /// 返回「是否真的改了」（调用方据此决定是否发版本号）。**相等即 no-op**：不写盘、不 bump。
    /// 这条路径被前端布局观察者高频调用（每次布局变化一次），相等时写入会与快照回推
    /// 互相激发成自循环。
    ///
    /// 锁内只做 map 操作与「谁真的变了」的收集（模块不变量 4）；写穿在锁外持闸门逐条进行
    /// （与 [`Registry::move_unit`] 同形：持闸门重新投影，否则并发写者会用更旧的快照
    /// 把别人刚写的标题 / 原生 id 盖回去）。
    pub fn apply_surface_entries(&self, entries: &[(String, bool)]) -> bool {
        let changed: Vec<String> = {
            let mut sessions = self.guard();
            entries
                .iter()
                .filter_map(|(session_id, docked_only)| {
                    let entry = sessions.get_mut(session_id)?;
                    if entry.docked_only == *docked_only {
                        return None;
                    }
                    entry.docked_only = *docked_only;
                    Some(session_id.clone())
                })
                .collect()
        };
        self.finish_batch(&changed)
    }

    /// 标记应用进入退出流程：之后的 `unregister` 只摘内存条目，不删持久化行。
    ///
    /// 必须在任何清理路径之前置位 —— 只有标志先置好，并发的关闭路径才不会把
    /// 「退出」写成「用户删光了所有会话」。
    pub fn begin_shutdown(&self) {
        self.shutting_down.store(true, Ordering::SeqCst);
    }

    /// 注销会话：先摘表（视图立即看不到），再 best-effort 删掉持久化行。
    ///
    /// 删行而不是标 `Closed`：注销 = 「这条会话从侧栏消失」（用户删除 / 进程结束）。
    /// 退出流程例外（[`Registry::begin_shutdown`]）。
    pub fn unregister(&self, session_id: &str) -> bool {
        let removed = self.guard().remove(session_id).is_some();
        if !removed {
            return false;
        }
        self.bump();
        if self.shutting_down.load(Ordering::SeqCst) {
            return true;
        }
        // 退出流程不回收附属资源：下次启动还能恢复。
        self.history.on_unregister(session_id);
        // 锁外落盘：失败只 warn（会话已经不可见了，不该因为库里写失败而卡住注销）。
        // 与 `persist_entry` 共用闸门：已摘掉内存条目的写者拿到闸门后会重读到 `None`，
        // 不会把刚删的行又写回去（“删完又被一个在途旧快照复活”）。
        let _gate = self.guard_gate();
        if let Err(e) = self.store.delete_cursor(session_id) {
            log::warn!("[live_sessions] failed to delete persisted cursor {session_id}: {e}");
        }
        true
    }

    /// 启动恢复：把持久化行投影回侧栏列表，返回**新插入**的条目数。
    ///
    /// 三条约束：
    /// - 状态一律 `Stopped`（见 `cursor::into_entry`）—— 不建 tab、不起进程、不 emit；
    /// - 已在表里的会话**不覆盖**：本次运行拿到的是更新的事实，恢复不该把它退回停止态；
    /// - 不写回库（只读），且整批只 bump 一次（一次插入 = 一次快照变化）。
    pub fn restore_from_store(&self) -> usize {
        // 同一个原生会话被 `--resume` 多次会留下多行 cursor（每次一个新 session_id）。
        // 先收敛再投影：只留每个「单元 + native id」最新的一行，其余从库里删掉，
        // 否则侧栏会挂着一串同名的重复行，且每启动一次都不会自己变少。
        let (cursors, stale) = dedupe_restorable(self.store.list_restorable());
        for session_id in stale {
            if let Err(e) = self.store.delete_cursor(&session_id) {
                log::warn!("[live_sessions] failed to delete duplicate cursor {session_id}: {e}");
            }
        }
        let restored: Vec<SessionEntry> = cursors
            .iter()
            .filter_map(ResumeCursor::into_entry)
            .collect();
        if restored.is_empty() {
            return 0;
        }
        let inserted = {
            let mut sessions = self.guard();
            let mut inserted = 0;
            for entry in restored {
                if sessions.contains_key(&entry.session_id) {
                    continue;
                }
                sessions.insert(entry.session_id.clone(), entry);
                inserted += 1;
            }
            inserted
        };
        if inserted > 0 {
            self.bump();
        }
        inserted
    }

    /// 让 `into` 继承 `from` 的身份（标题 / 已使用 / 原生会话 id），并摘掉 `from`。
    ///
    /// 用途：用户点「恢复」之后，新 PTY 是旧会话的**延续**，不是一条新会话。不继承的话，
    /// 新会话要等用户敲第一条输入才会被侧栏列出 —— 表现正是「点了恢复，那一行反而消失了」。
    ///
    /// 两条硬规则：
    /// - `from` 必须是**终止态**：把还活着的会话合并掉，等于让用户点一次就丢一条正在跑的会话；
    /// - 展示身份（标题 / `has_user_input` / native id）只补 `into` 缺的字段；运行历史
    ///   （`updated_at` / `started_at` / `turn_count`）继承自 `from`（`turn_count` 取大者）。
    ///
    /// # 第三条：团队成员会话不得被继承（归属守卫）
    ///
    /// 团队成员的条目`from` 可能是 `Stopped` 但**进程还活着**（用户把成员终端 tab 以
    /// 「后台运行」关掉，走 `close_and_notify` 只标状态不注销）。此时侧栏「点回那一行」会走
    /// `sessionTabFactory` 的「已结束 ⇒ 起新进程 + adopt」分支，而 `adopt` 一通过就摘掉成员
    /// 条目 ⇒ 进程变成**无主孤儿**，团队侧只剩「成员 offline」，与「CLI 自己崩了」无法区分。
    /// 成员的接管只有一条路：团队域（`team_resume`，它会铸新的 terminal id 并重建配置）。
    pub fn adopt(&self, from_session_id: &str, into_session_id: &str) -> bool {
        if from_session_id == into_session_id {
            return false;
        }
        let adopted = {
            let mut sessions = self.guard();
            let Some(from) = sessions.get(from_session_id).cloned() else {
                return false;
            };
            if !from.state.is_terminal() {
                return false;
            }
            // 归属守卫（与写门 / 删除守卫同一原则）：成员会话不归侧栏生命周期管。
            if matches!(
                from.attribution,
                crate::live_sessions::SessionAttribution::TeamMember { .. }
            ) {
                return false;
            }
            let Some(into) = sessions.get_mut(into_session_id) else {
                return false;
            };
            // 标题经**唯一写点**继承：`upgrade_title` 会重跑一次准入 + 覆盖序，
            // 于是「只能在 upgrade_title 一处写 title」这条不变量在继承路径上也成立 ——
            // 直接搬字段会开一条绕过准入的旁路（而单调升级会让旁路的噪声粘住）。
            upgrade_title(into, from.title_source, &from.title);
            if !into.has_user_input && from.has_user_input {
                into.has_user_input = true;
            }
            if into.native_session_id.is_none() {
                into.native_session_id = from.native_session_id;
            }
            // `into` 的 `updated_at` 此时只是新进程的出生时间，不是运行活动；不继承的话，
            // 上面搬入 `has_user_input` 会让它顶着「刚刚」跳到侧栏非运行组最前。
            into.updated_at = from.updated_at;
            into.started_at = from.started_at;
            into.turn_count = into.turn_count.max(from.turn_count);
            sessions.remove(from_session_id);
            true
        };
        if !adopted {
            return false;
        }
        self.bump();
        // 锁外落盘：新行先写、旧行后删。反过来的话，两次写之间崩溃会两行都丢；
        // 这个顺序最坏只留一条可见的陈旧 stopped 行（用户可手动删）。
        let _gate = self.guard_gate();
        self.write_entry(into_session_id);
        if let Err(e) = self.store.delete_cursor(from_session_id) {
            log::warn!("[live_sessions] failed to delete adopted cursor {from_session_id}: {e}");
        }
        // 附属资源回收走注入端口；adopt 失败时上面已提前 return，旧资源仍在。
        self.history.on_adopt(from_session_id, into_session_id);
        true
    }

    /// 把某单元的全部会话搬到另一个单元地址（worktree 改名后调用），返回搬动的条数。
    ///
    /// # 为什么需要它
    ///
    /// 单元身份 = `WorkspaceKey` = 项目 + **路径**。改名换了路径，于是所有以 key 为索引的
    /// 状态同时失效：侧栏按 key 等值分组（那一行再也挂不上任何会话），持久化行的
    /// `worktree_path` 仍指旧路径（重启后原样复活成孤儿）。本方法是「搬会话」的唯一实现。
    ///
    /// # 契约
    ///
    /// - 地址必须已是**身份形态**（`PartialEq` 按分量逐字比较，不做路径归一）；
    /// - `from == to` 或该单元没有条目 ⇒ `0`，**不 bump**（幂等）；
    /// - 团队成员会话一并搬（它们仍在同一棵树里）；写门（`ResumeCursor::from_entry`）
    ///   照旧跳过落库 —— 与 `.trellis/spec/backend/agent-chat-transports.md` 同一条。
    ///
    /// 锁内只改 map（模块不变量 4），落盘在锁外：`save_cursor` 的 `ON CONFLICT DO UPDATE`
    /// 已含 `project_id` / `worktree_path`，因此持久化行会跟着走。
    pub fn move_unit(&self, from: &WorkspaceSession, to: &WorkspaceSession) -> usize {
        if from == to {
            return 0;
        }
        let moved: Vec<String> = {
            let mut sessions = self.guard();
            let mut moved = Vec::new();
            for entry in sessions.values_mut() {
                if entry.workspace == *from {
                    entry.workspace = to.clone();
                    moved.push(entry.session_id.clone());
                }
            }
            moved
        };
        self.finish_batch(&moved);
        moved.len()
    }
}
