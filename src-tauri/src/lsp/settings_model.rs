//! LSP 设置的**三层模型**与两条通道的取值逻辑。
//!
//! ## 为什么需要它（2026-12-08 实测）
//!
//! 两条结构性缺口，都在同一处收口：
//!
//! 1. **`workspace/configuration` 是桩**：`build_client_capabilities()` 声明
//!    `workspace.configuration: true`，而 `server_request.rs` 对**每一个**
//!    `ConfigurationItem` 都回 `{}`。这是红线 14 的「声明了却没实现」。今天后果温和
//!    （jdtls 只用它拉 `java.format.tabSize` / `java.format.insertSpaces`），但它意味着
//!    我们没有任何设置通道。
//! 2. **`didChangeConfiguration` 从不发送**：我们声明
//!    `didChangeConfiguration.dynamicRegistration: false`，然后全仓零发送。jdtls 其实
//!    **实现了**该通知（`JDTLanguageServer.didChangeConfiguration` →
//!    `Preferences.updateFrom(settings)`），即设置本可热更新。
//!
//! 后果：改任何 Java 相关设置都必须重启会话，而 Java 重启 = 数十秒重新导入。
//!
//! ## 三层与合并语义
//!
//! | 层 | 来源 | 优先级 |
//! | --- | --- | --- |
//! | 插件默认 | 插件代码（`initialization_options` / provider） | 低 |
//! | 项目覆盖 | 持久化配置，按项目 × 语言定址 | 中 |
//! | 会话运行时覆盖 | 内存（自动降级 / 临时调整） | 高 |
//!
//! **合并是深合并（recursive merge）**，对象逐键递归、非对象整体替换、数组整体替换。
//! 理由：设置天然是树（`java.references.includeDecompiledSources`），按 section 整体替换
//! 会让「只改一个叶子」变成「重写整个 section」，用户改一项就静默丢掉同 section 的默认值。
//!
//! ## `null` 与 `{}` 的区别（不可混）
//!
//! `workspace/configuration` 的应答里：
//!
//! - 取不到该 section ⇒ 回 **`null`**（LSP 允许，语义 = 「我这边没有值，用你的默认」）；
//! - 回 `{}` 是错的 —— 服务器会把空对象当成「用户显式设为空」，覆盖它自己的默认值。

use serde_json::{Map, Value};

/// 设置的一个层：一份 `settings` 载荷（LSP `settings` 根的子树）。
pub type SettingsLayer = Value;

/// 三层设置模型（低 → 高）。
///
/// 层的缺省值是**空对象**而不是 `Value::default()`（= `Null`）：
/// 把 `Null` 当覆盖值会让深合并把整棵树替掉（见 [`deep_merge`] 的 `Null` 语义）。
#[derive(Debug, Clone)]
pub struct SettingsModel {
    /// 插件默认（随版本走）。
    pub plugin_default: SettingsLayer,
    /// 用户覆盖（`config.json` 的 `lsp.serverSettings[<languageId>]`）。
    pub user_override: SettingsLayer,
}

impl Default for SettingsModel {
    fn default() -> Self {
        Self {
            plugin_default: Value::Object(Map::new()),
            user_override: Value::Object(Map::new()),
        }
    }
}

/// 深合并：`over` 递归覆盖 `base`。
///
/// - `over` 是 `Null` ⇒ **视为没有覆盖**，原样返回 `base`（见下）；
/// - 两侧都是对象 ⇒ 逐键递归；
/// - 其余（数组 / 标量 / 类型不匹配）⇒ `over` 整体替换 `base`。
///
/// **`Null` 为何是「无覆盖」**：设置层的缺席在 JSON 里两种写法都有 —— 缺键与显式
/// `null`（`config.json` 手改、前端把整段置空）。若把 `null` 当覆盖值，它会把整棵
/// 子树替成 `null`，于是「用户没填这一层」变成「用户把这一层抹成空」，所有默认值
/// 静默消失。要表达「删掉这个值」请删键，不要写 `null`。
///
/// 数组不做逐元素合并：LSP 设置里的数组是**有序集合**（如 `importOrder`、
/// `referencedLibraries`），逐元素合并会造出用户从未写过的序列。
#[must_use]
pub fn deep_merge(base: &Value, over: &Value) -> Value {
    match (base, over) {
        (_, Value::Null) => base.clone(),
        (Value::Object(base_map), Value::Object(over_map)) => {
            let mut merged: Map<String, Value> = base_map.clone();
            for (key, over_value) in over_map {
                let next = match merged.get(key) {
                    Some(base_value) => deep_merge(base_value, over_value),
                    None => over_value.clone(),
                };
                merged.insert(key.clone(), next);
            }
            Value::Object(merged)
        }
        _ => over.clone(),
    }
}

impl SettingsModel {
    /// 求生效值：`plugin_default` ← `user_override`。
    #[must_use]
    pub fn effective(&self) -> Value {
        deep_merge(&self.plugin_default, &self.user_override)
    }

    /// 按 `workspace/configuration` 的 `items[].section` 取值。
    ///
    /// `section` 是**点分路径**（如 `java.format.tabSize`），按段下钻生效值。
    /// 取不到 ⇒ `None`（调用方必须回 `null`，**不得**回 `{}`）。
    #[must_use]
    pub fn section(&self, section: &str) -> Option<Value> {
        let effective = self.effective();
        let mut cursor = &effective;
        for segment in section.split('.').filter(|s| !s.is_empty()) {
            cursor = cursor.as_object()?.get(segment)?;
        }
        // 空对象等价于「没有值」：回 null 让服务器用它自己的默认，
        // 而不是用我们伪造的空 section 覆盖它。
        if cursor.as_object().is_some_and(Map::is_empty) {
            return None;
        }
        Some(cursor.clone())
    }
}

/// `workspace/configuration` 的应答体：**逐项**取值，取不到回 `null`。
///
/// 与 `SettingsModel::section` 的分工：本函数负责「按 LSP 的 items 数组形态组装应答」，
/// 取值语义只在 `section` 一处实现。
#[must_use]
pub fn configuration_response(model: &SettingsModel, items: &[Value]) -> Value {
    let answers: Vec<Value> = items
        .iter()
        .map(|item| {
            item.get("section")
                .and_then(Value::as_str)
                .and_then(|section| model.section(section))
                // 无 section（问整棵设置树）⇒ 回全量生效值。
                .or_else(|| item.get("section").is_none().then(|| model.effective()))
                // 取不到 ⇒ null（**不是** {}）。
                .unwrap_or(Value::Null)
        })
        .collect();
    Value::Array(answers)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn model() -> SettingsModel {
        SettingsModel {
            plugin_default: json!({
                "java": {
                    "references": { "includeDecompiledSources": false },
                    "format": { "tabSize": 4, "insertSpaces": true }
                }
            }),
            user_override: json!({}),
        }
    }

    /// AC1：项目层缺该键 ⇒ 回落插件默认（不是变 null）。
    #[test]
    fn project_layer_missing_key_falls_back_to_plugin_default() {
        let mut m = model();
        m.user_override = json!({ "java": { "format": { "tabSize": 2 } } });

        assert_eq!(m.section("java.format.tabSize"), Some(json!(2)));
        assert_eq!(
            m.section("java.format.insertSpaces"),
            Some(json!(true)),
            "项目层没写该键时必须回落插件默认"
        );
        assert_eq!(
            m.section("java.references.includeDecompiledSources"),
            Some(json!(false)),
            "同 section 的兄弟键也不得被项目层覆盖丢掉"
        );
    }

    /// AC1：用户覆盖优先于插件默认（两层模型的唯一优先级关系）。
    #[test]
    fn user_override_wins_over_plugin_default() {
        let mut m = model();
        m.user_override = json!({ "java": { "format": { "tabSize": 2 } } });

        assert_eq!(m.section("java.format.tabSize"), Some(json!(2)));
        assert_eq!(
            m.section("java.format.insertSpaces"),
            Some(json!(true)),
            "用户层没写的兄弟键必须回落插件默认"
        );
    }

    /// 数组整体替换（不逐元素合并）：`importOrder` 这类有序集合被合并会造出
    /// 用户从未写过的序列。
    #[test]
    fn arrays_are_replaced_not_merged() {
        let base = json!({ "java": { "completion": { "importOrder": ["java", "javax"] } } });
        let over = json!({ "java": { "completion": { "importOrder": ["com.acme"] } } });
        assert_eq!(
            deep_merge(&base, &over)["java"]["completion"]["importOrder"],
            json!(["com.acme"]),
            "数组必须整体替换"
        );
    }

    /// 深合并不丢兄弟键：只改一个叶子不得把同 section 的其他键抹掉。
    #[test]
    fn deep_merge_keeps_sibling_keys() {
        let base = json!({ "a": { "b": 1, "c": 2 } });
        let over = json!({ "a": { "b": 9 } });
        assert_eq!(deep_merge(&base, &over), json!({ "a": { "b": 9, "c": 2 } }));
    }

    /// AC2：未知 section 必须回 `null` 而**不是** `{}` —— 空对象会被服务器当成
    /// 「用户显式设为空」，覆盖它自己的默认值。
    #[test]
    fn unknown_section_answers_null_not_empty_object() {
        let m = model();
        assert_eq!(m.section("java.unknown.key"), None);

        let response = configuration_response(&m, &[json!({ "section": "java.unknown.key" })]);
        assert_eq!(
            response,
            json!([null]),
            "取不到必须回 null（回 {{}} 会覆盖服务器默认值）"
        );
    }

    /// AC2：空对象 section 也视为「没有值」。
    #[test]
    fn empty_object_section_is_treated_as_absent() {
        let m = SettingsModel {
            plugin_default: json!({ "java": { "empty": {} } }),
            ..SettingsModel::default()
        };
        assert_eq!(m.section("java.empty"), None);
    }

    /// AC2：已知 section 返回生效值；多项按 items 顺序逐项应答。
    #[test]
    fn known_sections_answer_effective_values_in_order() {
        let mut m = model();
        m.user_override = json!({ "java": { "format": { "tabSize": 2 } } });

        let response = configuration_response(
            &m,
            &[
                json!({ "section": "java.format.tabSize", "scopeUri": "file:///p" }),
                json!({ "section": "java.unknown" }),
                json!({ "section": "java.format.insertSpaces" }),
            ],
        );
        assert_eq!(response, json!([2, null, true]));
    }

    /// 无 `section` 的 item（问整棵设置树）⇒ 回全量生效值。
    #[test]
    fn item_without_section_answers_whole_tree() {
        let m = model();
        let response = configuration_response(&m, &[json!({})]);
        assert_eq!(response[0]["java"]["format"]["tabSize"], json!(4));
    }

    /// **回归**：层的缺省值必须是空对象。
    ///
    /// 事故形态（2026-12-08 实测）：`SettingsModel::default()` 曾由 `Value::default()`
    /// 派生，而那是 `Null` —— 深合并把 `Null` 当覆盖值，于是插件默认整棵树被替成
    /// `null`，`workspace/configuration` 对已知 section 全答 `null`（看似「没设置」，
    /// 实则把服务器默认也抹掉了）。
    #[test]
    fn default_model_keeps_plugin_defaults_intact() {
        let m = SettingsModel {
            plugin_default: json!({ "java": { "format": { "tabSize": 4 } } }),
            ..SettingsModel::default()
        };
        assert_eq!(m.section("java.format.tabSize"), Some(json!(4)));
    }

    /// `Null` 覆盖值 = 「无覆盖」，不得抹掉下层。
    #[test]
    fn null_override_means_absent_not_erased() {
        let base = json!({ "a": { "b": 1 } });
        assert_eq!(
            deep_merge(&base, &Value::Null),
            base,
            "null 覆盖必须视为「没有覆盖」"
        );
        assert_eq!(
            deep_merge(&base, &json!({ "a": Value::Null }))["a"]["b"],
            json!(1)
        );
    }
}
