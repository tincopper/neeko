use serde_json::{json, Value};

/// Session id used by every mock response.
pub(super) const SESSION_ID: &str = "mock-s1";

/// 模型配置项的 `id`。**故意不叫 `"model"`** —— 规范只说 `category` 是语义判据，
/// `id` 没有命名约束。用它当 mock 的标识，可以钉住「按 category 定位」这条契约：
/// 若实现退回按 `id == "model"` 查找，这里立刻失败。
pub(super) const MODEL_CONFIG_ID: &str = "mock-primary-model";

/// mock 提供的可选模型。
const MOCK_MODELS: &[(&str, &str)] = &[
    ("mock-fast", "Mock Fast"),
    ("mock-thorough", "Mock Thorough"),
];

/// 初始模型。
pub(super) const DEFAULT_MODEL: &str = "mock-fast";

/// 构造 `configOptions` 全量数组（`session/new` 与 `set_config_option` 共用）。
///
/// 真实 agent 的响应是**全量**状态，不是增量 —— mock 保持同样语义，否则客户端
/// 「整体替换」的实现会被测成「局部合并也能过」。
pub(super) fn config_options(current_model: &str, fast_mode: bool) -> Value {
    let model_options: Vec<Value> = MOCK_MODELS
        .iter()
        .map(|(value, name)| json!({ "value": value, "name": name }))
        .collect();

    json!([
        {
            "id": MODEL_CONFIG_ID,
            "name": "Model",
            "description": "Model used for this session",
            "category": "model",
            "type": "select",
            "currentValue": current_model,
            "options": model_options
        },
        {
            "id": "context-size",
            "name": "Context size",
            "category": "model_config",
            "type": "select",
            "currentValue": "200k",
            "options": [
                { "value": "100k", "name": "100k" },
                { "value": "200k", "name": "200k" }
            ]
        },
        {
            "id": "reasoning-effort",
            "name": "Reasoning effort",
            "category": "thought_level",
            "type": "select",
            "currentValue": "medium",
            "options": [
                { "value": "low", "name": "Low" },
                { "value": "medium", "name": "Medium" }
            ]
        },
        {
            "id": "fast-mode",
            "name": "Fast mode",
            "category": "model_config",
            "type": "boolean",
            "currentValue": fast_mode
        },
        {
            // `mode` 是 ACP 规范的第四类 category（build / plan）。
            // 真实 agent 里目前**没有**任何一家下发它 —— mock 先覆盖，
            // 这样「模式这条链」在进程内就能验证，等真实 agent 支持时
            // 前端无需改动（能力位 + 通用渲染已在位）。
            "id": "session-mode",
            "name": "Mode",
            "category": "mode",
            "type": "select",
            "currentValue": "build",
            "options": [
                { "value": "build", "name": "Build" },
                { "value": "plan", "name": "Plan" }
            ]
        }
    ])
}
