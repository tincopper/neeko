use std::sync::Arc;

use super::super::config_options::ConfigState;
use super::super::protocol::ServeProtocol;

/// serve 请求作用域：实例地址 + 协议版本 + 项目目录。
///
/// 三者共同决定一条会话的路由（serve 按 `directory` 分片，实测缺 directory 的 question
/// 回执返回 404；协议版本决定端点前缀），故合成一个参数：既表达「这是同一个概念」，
/// 也让 `run_request_loop` 待在 clippy `too_many_arguments`（≤7）内。
#[derive(Clone, Copy)]
pub(super) struct ServeScope<'a> {
    pub(super) base_url: &'a str,
    pub(super) protocol: ServeProtocol,
    pub(super) directory: &'a str,
    /// V2 待答表单的 `form_id → field key`（见 `ServeConnection::pending_forms`）。
    /// V1 路径不读它。
    pub(super) pending_forms: &'a std::sync::Mutex<std::collections::HashMap<String, String>>,
}

/// V1 的 per-prompt 选项：模式与思考等级都只能随下一轮 prompt 下发。
///
/// V1 没有「立即改模式」的端点（2.0 才有 `POST .../agent`），也没有独立切档位
/// 的端点（档位是 `Model.Ref.variant`，V1 的模型本身也是 per-prompt）。
/// 所以点选后必须记住，等下一轮带上 —— 否则用户点了没反应。
#[derive(Debug, Default)]
pub(super) struct PendingTurnOptions {
    pub(super) agent: Option<String>,
    pub(super) variant: Option<String>,
}

/// 一个会话的两个身份：serve 侧 id 与 Neeko 侧 id。
///
/// 合成一个参数而不是两个：它们在这个文件里**总是一起出现**（写通道要前者拼
/// URL、要后者填 `StreamEvent`），分开传既有「传错顺序」的风险，也让
/// `handle_config_option` 超出 clippy 的 7 参数上限。
#[derive(Clone, Copy)]
pub(super) struct SessionIds<'a> {
    pub(super) serve_sid: &'a str,
    pub(super) session_id: &'a str,
}

/// 请求循环里需要**跨请求**保留的会话状态。
///
/// 合成一个结构而不是散成多个参数：`run_request_loop` 已有 7 个参数（clippy 上限），
/// 而这些状态共同回答「这个会话现在是什么状态」，本来就该在一起。
pub(super) struct LoopState {
    /// V1 的 per-prompt 选项（下一轮 Turn 带上）。
    pub(super) pending: PendingTurnOptions,
    /// 配置项状态（agent / variant / 档位候选）。
    ///
    /// **唯一真相**，且与 pump task 共享：写通道改它、
    /// `session.step.started` 校正它、回推时由它重建全量载荷
    /// （`ConfigState::to_options`）。不再单独存一份 `Vec<SessionConfigOption>`
    /// —— 两份必然漂移。
    pub(super) config: Arc<std::sync::Mutex<ConfigState>>,
}
