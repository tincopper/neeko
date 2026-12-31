//! 运行时发现的 Agent 模型条目。

use serde::{Deserialize, Serialize};

/// 一个可选的模型条目（运行时发现，不持久化）。
///
/// # 字段为什么只有三个
///
/// 这与 ACP 的 `SessionConfigSelectOption` 一一对应（`value` / `name` /
/// `description`），因为模型列表的正统来源就是协议本身。
///
/// 早先这里有 `provider_id` / `provider_name` / `context_window` /
/// `supported_reasoning_efforts` / `default_reasoning_effort` / `is_free` —— 全部
/// 由 opencode 的私有 NDJSON（`providerID`、`limit.context`、
/// `variants[].reasoningEffort`、`cost`）解析而来。把它们放在这个通用类型里，等于把
/// **单个 agent 的私有能力伪装成通用契约**，任何走别的传输的 agent 都只能填 `None`。
///
/// 这些信息在 ACP 里有正当归属：`category: "model_config"` 的会话配置项
/// （上下文大小、速度/质量取舍）与 `category: "thought_level"`（推理档位）。
/// 它们**不是模型条目的属性**，而是与模型相关的独立配置项 —— 见
/// `agent/chat/adapter/acp_config.rs`。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ModelInfo {
    /// 模型标识。**对其语义作不透明处理**：opencode 用 `provider/model` 复合串，
    /// Claude 可能是 `default` 这类别名，不解析、不拆分。
    pub id: String,
    /// 展示名。
    pub name: String,
    /// 可选说明。
    #[serde(default)]
    pub description: Option<String>,
    /// 可选**分组标识** —— 当 `id` 在列表内不唯一时，与它一起构成主键。
    ///
    /// 真实场景：Pi 的 `get_available_models` 里 `deepseek-v4-pro` 会同时出现在
    /// `deepseek` / `opencode` / `ark-coding-plan` 等 provider 下（实测 224 条
    /// 只有 194 个唯一 id）。用裸 `id` 当 React key 会重复、当选中判定会让
    /// 多行同时高亮。
    ///
    /// 语义保持**不透明**：Pi 填 provider 名，别的 agent 可以填任何能把同名项
    /// 区分开的字符串（或 `None` = 无分组需求）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
}
