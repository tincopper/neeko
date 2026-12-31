//! Pi rpc 会话状态：`PiSession` 字段、`AgentSession` 状态机与事件账本。
//!
//! 字段 `pub(super)` 供
//! [`super::lifecycle`] 构造会话；跨事件事实（`turn_failed`）与待拉遥测标记
//!（`stats_pull_pending`）只在这里读写。

use std::collections::VecDeque;
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use tokio::sync::mpsc;

use async_trait::async_trait;
use serde_json::{json, Value};

use super::super::process::PiRpcProcess;
use super::super::translate::{self, ApprovalKind};
use super::projection::meta_from_stats;
use crate::agent::chat::adapter::session_config::{current_model_from_config, ConfigOptionsState};
use crate::agent::chat::adapter::AgentSession;
use crate::agent::chat::events::{SessionRequest, StreamEvent, TurnEndReason};
use crate::common::error::AppError;

/// `get_session_stats` 的专用超时。
///
/// 刻意短于 `process::AUX_TIMEOUT`（5s）：stats 拉取是**best-effort 遥测**，
/// 且落在事件空闲窗口（见 [`PiSession::next`]）—— 用户在空档期发出下一条
/// 消息时，新话轮的流式事件要排队等这次 RPC 落幕，旧版 pi 对未知命令不回应
/// 的场景下 5s 会把新回合首字拖到不可接受；2s 上限把损害框在该窗口内。
const STATS_TIMEOUT: Duration = Duration::from_secs(2);

/// 一条 pi 会话。
pub struct PiSession {
    /// 进程连接。`Arc` 共享给请求 pump —— `request_channel()` 签名是 `&self`，
    /// 拿不到 `&mut self`，所以处理请求的代码必须在独立 task 里跑。
    pub(super) proc: Arc<PiRpcProcess>,
    /// 事件流（从 `proc` **取走**，由本会话独占）。
    ///
    /// 不放在 `proc` 里对共享消费者持有：事件是单消费者资源，独占后就无需
    /// 任何锁、也不会与 pump task 抢。`None` = 流已关闭。
    pub(super) events: Option<mpsc::Receiver<Value>>,
    pub(super) session_id: String,
    /// pi 自己的会话 id（`get_state.sessionId`）。
    ///
    /// 用于 `resume_id()` —— `conversation/adapters/pi.rs` 的 `resume_command`
    /// 已经能把它拼成 `pi --session <id>`，缺的只是 chat 侧把它暴露出来。
    pub(super) native_session_id: Option<String>,
    /// 待回答的审批：`extension_ui_request.id` → 它的回答形状。
    ///
    /// 存在的理由：`Approve { call_id, allow }` 只有一个布尔，而要回写的字段名
    /// 取决于是 `confirm`（`confirmed`）还是 `select`（`value`）。这个形状只在
    /// 请求本身里，`allow` 带不过来 —— 必须在发出审批时记下。
    pub(super) pending_approvals: Arc<StdMutex<std::collections::HashMap<String, ApprovalKind>>>,
    /// 会话配置状态（与请求 pump 共享）。
    ///
    /// `next()` 需要从中读**当前模型**（`get_session_stats` 的响应里没有模型名，
    /// `Meta.model` 只能取这份共享状态 —— pump 切完模型会 `replace` 它，所以
    /// 这里读到的一直是新鲜值）。
    pub(super) configs: Arc<ConfigOptionsState>,
    /// **本轮是否已报过错误**（跨事件事实，`absorb` 维护，`agent_settled` 消费）。
    ///
    /// 为什么不能放在 `translate`：它是纯函数，只看得到一条 pi 事件；而失败与
    /// 终止是**两条**事件（`turn_end{stopReason:error}` → `Error`，随后
    /// `agent_settled` → `TurnEnd`）。
    ///
    /// 不记这个事实的后果：失败轮先报「会话异常终止」，紧接着 settle 又报
    /// 「任务完成」—— `chat/notify.rs` 明确要求二者互斥（`TurnEnd{error}` 留给
    /// Error / SessionDone 事件，避免双发）。
    pub(super) turn_failed: bool,
    /// **待拉的会话统计**（`agent_settled` 置位，空闲窗口消费）。
    ///
    /// 为什么不就地拉取：`agent_settled` 的翻译分支里 TurnEnd 刚入队，就地
    /// `await` 会让它的交付串行等一次遥测 RPC —— 必要数据（回合终点，延迟
    /// 敏感）被可选数据（usage，可慢）阻塞。置位后由下一次 `next()` 在
    /// `pending` 排空、即将阻塞读进程时拉取，延迟落在回合间空档，对用户不可见。
    pub(super) stats_pull_pending: bool,
    /// 已就绪、待 `next()` 取走的事件队列。
    ///
    /// **两个生产者**：
    /// 1. 握手期：`SessionStart` + `ContextInit`（`start_with` 里 push）；
    /// 2. 运行期：`translate` 的输出（可能是 0..n 条）、以及 `refresh_configs`
    ///    产生的 `ConfigOptionUpdate`。
    ///
    /// 用队列而不是单槽：`next()` 一次只能返回一个，而上面任一路径都可能
    /// 一次产出多条。多生产者 + 单消费者的形状决定了必须有缓冲。
    ///
    /// 注意：当前 `translate` 对每条 pi 事件的映射都是 ≤1 条 `StreamEvent`
    /// （`text_delta` / `thinking_delta` / `agent_settled` 各 1，其余 0）。
    /// 所以「一次产出多条」今天只在 `start` 与 `refresh_configs` 里发生。
    /// 一旦二期补上「同一条 pi 事件既产出 `TurnEnd` 又产出 `ConfigOptionUpdate`」，
    /// 队列的存在就是正确性的必要条件（ACP 那边已是这个形状）。
    pub(super) pending: VecDeque<StreamEvent>,
    /// pump 产出的额外事件（`ConfigOptionUpdate` / 请求失败）。
    ///
    /// 单独一条通道而不是直接写 `pending`：`pending` 归 `&mut self` 所有，
    /// pump 拿不到；而这两类事件必须能被 `next()` 交付给前端。
    ///
    /// `Option` 包一层是为了表达「pump 已退出」：`recv()` 返回 `None` 之后
    /// **必须把这个分支从 `select!` 里摘掉**，否则下一轮它立刻又就绪，形成
    /// 忙自旋（CPU 满转且永远轮不到进程事件流）。
    pub(super) request_events: Option<mpsc::Receiver<StreamEvent>>,
    /// 页面 → 会话的请求通道。
    ///
    /// **没有它多轮对话就不成立**：`spawn_session_pipeline` 只在
    /// `request_channel()` 返回 `Some` 时把会话注册进 `AgentChatManager`，
    /// 而 `agent_stream` 的续聊分支靠 `manager.owns()` 判断。返回 `None`
    /// 会让每次发消息都 `create()` 一个新会话 —— 新会话握手后从不发 prompt，
    /// 前端就永远停在 thinking。
    pub(super) request_tx: mpsc::Sender<SessionRequest>,
}

#[async_trait]
impl AgentSession for PiSession {
    async fn next(&mut self) -> Option<Result<StreamEvent, AppError>> {
        loop {
            // 先清空缓冲：`translate` 与 pump 都可能一次产出多个事件。
            if let Some(ev) = self.pending.pop_front() {
                return Some(Ok(ev));
            }

            // stats 拉取落在**事件空闲窗口**：`pending` 排空、即将阻塞等新事件
            // 时才发 `get_session_stats`。TurnEnd（必要数据）因此不等遥测；
            // 拉取期间的延迟发生在回合间空档，用户不可见。会话流已关闭时跳过
            //（写向死进程只会白等一次超时）。失败只 debug 日志：遥测缺失不等于
            // 回合失败，**不发 Error 事件**（旧版 pi 没有 `get_session_stats`
            // 时表现为「无计量器」，无害）。
            if self.stats_pull_pending && self.events.is_some() {
                self.stats_pull_pending = false;
                let model = current_model_from_config(&self.configs.snapshot()).unwrap_or_default();
                match self
                    .proc
                    .request(json!({"type": "get_session_stats"}), Some(STATS_TIMEOUT))
                    .await
                {
                    Ok(data) => {
                        if let Some(meta) = meta_from_stats(&self.session_id, &model, &data) {
                            self.pending.push_back(meta);
                        }
                    }
                    Err(e) => {
                        log::debug!("[pi-rpc] session stats unavailable, skipping meta: {e}");
                    }
                }
                continue;
            }

            // 两路来源：进程事件流 + pump 产出（ConfigOptionUpdate / 请求错误）。
            // 只等进程那一侧会让 pump 的事件永远交付不出去。
            //
            // pump 退出（`recv()` 返回 `None`）后把 `request_events` 置 `None`
            // 并**摘掉该分支** —— 否则已关闭的 receiver 每轮都 ready，
            // `select!` 会一再选中它形成忙自旋（CPU 空转，且进程事件永远排不上）。
            // 之后由进程事件流单独决定会话终止。
            let from_request = async {
                match self.request_events.as_mut() {
                    Some(rx) => rx.recv().await,
                    // 分支已摘除：永不就绪（`select!` 的惯用写法）。
                    None => std::future::pending().await,
                }
            };
            // 事件流已关闭（进程退出后的下一轮）→ 会话结束。
            let events = self.events.as_mut()?;
            tokio::select! {
                from_request = from_request => {
                    match from_request {
                        Some(ev) => return Some(Ok(ev)),
                        // pump 已退出：摘掉分支，下一轮只等进程事件流。
                        None => self.request_events = None,
                    }
                }
                raw = events.recv() => {
                    let Some(raw) = raw else {
                        // 进程侧事件流结束 = 会话到此结束。
                        self.events = None;
                        return None;
                    };
                    let translated = translate::translate(&self.session_id, &raw);
                    // 审批事件与它的回写形状来自**同一次**翻译 —— 分成两条路径
                    // 各自解析 `extension_ui_request` 会让两者静默漂移。
                    if let Some((id, kind)) = translated.approval {
                        if let Ok(mut m) = self.pending_approvals.lock() {
                            m.insert(id, kind);
                        }
                    }
                    let settled = translated.settled;
                    self.absorb(translated.events);
                    // `agent_settled` = 回合稳定终点 → 标记待拉会话统计（上下文
                    // 用量的唯一真实数据源）。**不就地拉取**：TurnEnd 刚入队，
                    // 就地 await 会把它的交付串行等在一次遥测 RPC 上 —— 拉取
                    // 由下一轮循环顶部的空闲窗口分支消费（见 next 开头）。
                    if settled {
                        self.stats_pull_pending = true;
                    }
                }
            }
        }
    }

    async fn send(&mut self, req: SessionRequest) -> Result<(), AppError> {
        // 与 manager 路由走**同一条路径**：入队后由 pump 统一处理。
        // 直接写 `proc` 会让 `send()` 与 pump 各自持有一半状态
        //（例如 pump 改了 `configs`，`send()` 却还在用旧快照判断）。
        self.request_tx
            .send(req)
            .await
            .map_err(|_| AppError::Agent("pi-rpc: request pump is gone".into()))
    }

    fn request_channel(&self) -> Option<mpsc::Sender<SessionRequest>> {
        // **必须返回 Some**：`spawn_session_pipeline` 只在它非 `None` 时把会话
        // 注册进 `AgentChatManager`。返回 `None` 会让 `agent_stream` 的续聊
        // 分支永久失配（`owns()` 恒 false），于是每次发消息都新建会话 ——
        // 新会话握手后从不发 prompt，前端永远停在 thinking。
        Some(self.request_tx.clone())
    }

    async fn cancel(&mut self) {
        let _ = self.proc.send(json!({"type": "abort"})).await;
        self.proc.dispose();
    }

    /// pi 的 native session id（来自握手时的 `get_state`）。
    ///
    /// 两个消费方：
    /// 1. `conversation/adapters/pi.rs::resume_command` —— 拼成 `pi --session <id>`
    ///    （终端侧原生恢复）；
    /// 2. `PiRpcAdapter::resume` —— 用它校验这次 spawn **确实绑定到了请求的那个会话**
    ///    （`ensure_bound_to`）。绑定错会话比失败更糟：用户以为在续写原会话，实际在
    ///    污染另一条会话的上下文。
    ///
    /// 返回 `None` 会让「历史会话 → 继续聊」这条入口消失。
    fn resume_id(&self) -> Option<String> {
        self.native_session_id.clone()
    }
}

impl PiSession {
    /// 把一次翻译产出入队，并在**事件边界**维护「本轮已失败」这条跨事件事实。
    ///
    /// # 为什么需要它
    ///
    /// 一条话轮的失败由 `translate` 产出 `Error`，而终止由**另一条**事件
    /// （`agent_settled`）产出 `TurnEnd`。两侧都只看得见自己那条事件：
    ///
    /// - `translate` 是纯函数，无状态（这是它可被密集单测的前提，不能破）；
    /// - `agent_settled` 的载荷只有 `aborted`，不包含「本轮是否报过错」。
    ///
    /// 于是 `TurnEnd{Completed}` 会紧随 `Error` 到达，`chat/notify.rs` 的两条互斥
    /// 声明被同时触发（「会话异常终止」+「任务完成」）。
    ///
    /// 修法：把**判定输入**（这一轮失败过没有）记在这里，让它与 `TurnEnd` 在
    /// 同一个事件边界上汇合。
    ///
    /// # 为什么在入队时改写，而不是在 `next()` 出队时
    ///
    /// 入队就是事件产生的那个时刻，此时「本轮」是唯一确定的。
    /// 出队时再判会让 `TurnEnd` 与它前面那条 `Error` 的对应关系取决于队列
    /// 消费速度 —— 那是另一个时序 bug。
    fn absorb(&mut self, events: Vec<StreamEvent>) {
        for ev in events {
            match ev {
                // 失败标记：任何带 Agent/Protocol/Transport 性质的错误都说明本轮没成功。
                StreamEvent::Error { .. } => {
                    self.turn_failed = true;
                    self.pending.push_back(ev);
                }
                // 失败轮的 settle 是 `Completed`（pi 不认为「上游报错」算 abort）——
                // 但对我们它**不是**完成：用户没拿到结果。改成 `Error`，让
                // `chat/notify.rs` 走 Failed 而不是 Completed，且与前面那条 `Error`
                // 同类同 session（节流窗口内合并）。
                StreamEvent::TurnEnd {
                    session_id,
                    turn_id,
                    reason,
                } => {
                    self.pending.push_back(StreamEvent::TurnEnd {
                        session_id,
                        turn_id,
                        reason: if self.turn_failed {
                            TurnEndReason::Error
                        } else {
                            reason
                        },
                    });
                    // 终止事件本身就是账本的终点（下一轮从干净状态开始）。
                    self.turn_failed = false;
                }
                // 不要在这里加 `TurnStart` 分支：pi 传输**从不产出**
                // `StreamEvent::TurnStart` —— `translate` 没有那个臂，`turn_start`
                // 落进 `unmapped` 分支。写一条不可达的清零路径 = 自己造「声明了
                // 却没人实现」，反而让人误以为有两条保障。
                other => self.pending.push_back(other),
            }
        }
    }
}
