//! `workspace/symbol` 响应归一（可定位结果提取 + preauth 目标上限）。
//!
//! 为什么需要本模块：`workspace/symbol` 的结果要能被点击打开，而项目外目标只有在
//! 该 URI 进入 preauth 表后才可读。后端在返回前把**响应实际给出的** URI 记账；本模块
//! 负责从原始响应中取出「有 URI + range 的可定位符号」，并把不同 URI 的数量压在
//! [`MAX_WORKSPACE_SYMBOL_URIS`] 之内（= preauth 每会话容量），使 palette 里能看到的
//! 每一项都仍可打开。
//!
//! 不声明 `workspace.symbol.resolveSupport`，因此无 `range` 的 `WorkspaceSymbol` 不是
//! 可跳转目标 —— 跳过，绝不伪造 `0:0`。

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::types::{LspPosition, LspRange};

/// 单次返回的最大符号数（与前端 palette 展示上限同源，避免无界载荷）。
pub const MAX_WORKSPACE_SYMBOLS: usize = 200;

/// 单次返回/记账的最大**不同** URI 数（= preauth 每会话 FIFO 容量）。
pub const MAX_WORKSPACE_SYMBOL_URIS: usize = super::preauth::MAX_URIS_PER_SESSION;

/// 一个可定位的 workspace 符号（已归一，前端不再解析原始 LSP 形态）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSymbolDto {
    /// 符号名。
    pub name: String,
    /// LSP `SymbolKind`（缺失按 0 = 未知处理，不丢弃符号）。
    pub kind: u32,
    /// 容器名（类 / 模块 / 命名空间），用于区分同名符号。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub container_name: Option<String>,
    /// 目标文档 URI（`file://` 或 `jdt://`，原样保留）。
    pub uri: String,
    /// 符号所在范围（0-based）。
    pub range: LspRange,
}

/// 提取结果：可定位符号 + 是否因上限丢弃了后续结果。
#[derive(Debug, Clone)]
pub struct ExtractedWorkspaceSymbols {
    /// 可定位符号（保持服务器返回顺序）。
    pub symbols: Vec<WorkspaceSymbolDto>,
    /// `true` = 有结果因符号数或不同 URI 上限被丢弃，调用方应提示收窄 query。
    pub truncated: bool,
}

/// 从 `workspace/symbol` 原始响应中提取可定位符号。
///
/// - 接受 `SymbolInformation[]` / `WorkspaceSymbol[]`（也容忍单个对象）；
/// - 只保留同时有 `uri` 与 `range` 的项（无 range 项不可精确定位，跳过）；
/// - 不同 URI 数量超过 [`MAX_WORKSPACE_SYMBOL_URIS`] 时，不再收录新 URI 的符号；
/// - 符号数超过 [`MAX_WORKSPACE_SYMBOLS`] 时停止收录。
#[must_use]
pub fn extract_workspace_symbols(value: &Value) -> ExtractedWorkspaceSymbols {
    let items: Vec<&Value> = match value {
        Value::Array(items) => items.iter().collect(),
        Value::Object(_) => vec![value],
        _ => Vec::new(),
    };

    let mut symbols: Vec<WorkspaceSymbolDto> = Vec::new();
    let mut seen_uris: Vec<String> = Vec::new();
    let mut truncated = false;

    for item in items {
        let Some(symbol) = parse_symbol(item) else {
            // 畸形条目不是「被上限丢弃」，只是不可解析：跳过且不报告截断。
            continue;
        };
        if symbols.len() >= MAX_WORKSPACE_SYMBOLS {
            truncated = true;
            break;
        }
        if !seen_uris.iter().any(|u| u == &symbol.uri) {
            if seen_uris.len() >= MAX_WORKSPACE_SYMBOL_URIS {
                // 新 URI 会让记账集合超过 preauth 容量 ⇒ 该项（及其后续新 URI）不可打开，
                // 报告截断，提示收窄 query。
                truncated = true;
                continue;
            }
            seen_uris.push(symbol.uri.clone());
        }
        symbols.push(symbol);
    }

    ExtractedWorkspaceSymbols { symbols, truncated }
}

impl ExtractedWorkspaceSymbols {
    /// 结果中出现过的**不同** URI（保持首次出现顺序）—— preauth 记账集合的唯一来源。
    ///
    /// 上限由提取阶段保证（≤ [`MAX_WORKSPACE_SYMBOL_URIS`]）；消费方不得再自行拼一份
    /// 去重逻辑（否则「记账集合」与「返回集合」会分叉）。
    #[must_use]
    pub fn distinct_uris(&self) -> Vec<String> {
        let mut seen = std::collections::HashSet::new();
        self.symbols
            .iter()
            .filter(|s| seen.insert(s.uri.clone()))
            .map(|s| s.uri.clone())
            .collect()
    }
}

/// 校验并归一 workspace-symbol 查询：trim 后不得为空。
///
/// 空 query 会被服务器当作「枚举整个工作区符号索引」，而 Neeko 的 IPC 不适合无界结果
/// （红线 4）；命令层因此拒绝空 query，消费侧应在输入为空时不发请求。
pub fn normalize_query(query: &str) -> Result<&str, &'static str> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Err("workspace symbol query must not be empty");
    }
    Ok(trimmed)
}

/// 解析单个可定位符号：`name` + `location.uri` + `location.range` 缺一不可。
fn parse_symbol(item: &Value) -> Option<WorkspaceSymbolDto> {
    let name = item.get("name")?.as_str()?.trim();
    if name.is_empty() {
        return None;
    }
    let location = item.get("location")?;
    let uri = location.get("uri")?.as_str()?.trim();
    if uri.is_empty() {
        return None;
    }
    let range = parse_range(location.get("range")?)?;
    // LSP `SymbolKind` 是 1..=26 的小整数；超范围（畸形载荷）按 0（未知）处理。
    let kind = item
        .get("kind")
        .and_then(Value::as_u64)
        .and_then(|k| u32::try_from(k).ok())
        .unwrap_or(0);
    Some(WorkspaceSymbolDto {
        name: name.to_string(),
        kind,
        container_name: item
            .get("containerName")
            .and_then(Value::as_str)
            .map(str::to_string),
        uri: uri.to_string(),
        range,
    })
}

/// 解析单个位置（与 `symbol.rs` 同口径；缺失/畸形返回 `None`）。
fn parse_range(value: &Value) -> Option<LspRange> {
    let start = value.pointer("/start")?;
    let end = value.pointer("/end")?;
    Some(LspRange {
        start: LspPosition {
            line: u32::try_from(start.get("line")?.as_u64()?).ok()?,
            character: u32::try_from(start.get("character")?.as_u64()?).ok()?,
        },
        end: LspPosition {
            line: u32::try_from(end.get("line")?.as_u64()?).ok()?,
            character: u32::try_from(end.get("character")?.as_u64()?).ok()?,
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn symbol(name: &str, uri: &str, line: u64) -> Value {
        json!({
            "name": name,
            "kind": 5,
            "containerName": "pkg",
            "location": {
                "uri": uri,
                "range": {
                    "start": { "line": line, "character": 0 },
                    "end": { "line": line, "character": 4 }
                }
            }
        })
    }

    #[test]
    fn extracts_symbol_information_with_range() {
        let raw = json!([symbol("Foo", "file:///repo/Foo.java", 10)]);
        let got = extract_workspace_symbols(&raw);
        assert!(!got.truncated);
        assert_eq!(got.symbols.len(), 1);
        assert_eq!(got.symbols[0].name, "Foo");
        assert_eq!(got.symbols[0].kind, 5);
        assert_eq!(got.symbols[0].container_name.as_deref(), Some("pkg"));
        assert_eq!(got.symbols[0].uri, "file:///repo/Foo.java");
        assert_eq!(got.symbols[0].range.start.line, 10);
    }

    #[test]
    fn accepts_workspace_symbol_shape() {
        // WorkspaceSymbol 与 SymbolInformation 的 location 形态相同（uri + range）。
        let raw = json!([{
            "name": "Bar",
            "kind": 23,
            "location": {
                "uri": "file:///repo/bar.go",
                "range": {
                    "start": { "line": 2, "character": 6 },
                    "end": { "line": 2, "character": 9 }
                }
            }
        }]);
        let got = extract_workspace_symbols(&raw);
        assert_eq!(got.symbols.len(), 1);
        assert_eq!(got.symbols[0].name, "Bar");
        assert_eq!(got.symbols[0].range.start.character, 6);
    }

    #[test]
    fn skips_symbols_without_range() {
        let raw = json!([
            {
                "name": "NoRange",
                "kind": 5,
                "location": { "uri": "file:///repo/A.java" }
            },
            symbol("HasRange", "file:///repo/B.java", 1)
        ]);
        let got = extract_workspace_symbols(&raw);
        assert_eq!(got.symbols.len(), 1, "无 range 项不得伪造 0:0 落点");
        assert_eq!(got.symbols[0].name, "HasRange");
    }

    #[test]
    fn dedupes_uri_but_keeps_multiple_symbols_per_uri() {
        let raw = json!([
            symbol("A", "file:///repo/A.java", 1),
            symbol("B", "file:///repo/A.java", 2)
        ]);
        let got = extract_workspace_symbols(&raw);
        assert_eq!(got.symbols.len(), 2, "同一文件内的多个符号都要保留");
    }

    #[test]
    fn caps_distinct_uris_and_marks_truncated() {
        let items: Vec<Value> = (0..(MAX_WORKSPACE_SYMBOL_URIS + 5))
            .map(|i| {
                symbol(
                    &format!("S{i}"),
                    &format!("file:///repo/{i}.java"),
                    i as u64,
                )
            })
            .collect();
        let got = extract_workspace_symbols(&Value::Array(items));
        assert!(got.truncated, "超过 URI 上限必须报告截断");
        let distinct: std::collections::HashSet<&str> =
            got.symbols.iter().map(|s| s.uri.as_str()).collect();
        assert!(distinct.len() <= MAX_WORKSPACE_SYMBOL_URIS);
    }

    #[test]
    fn caps_symbol_count_and_marks_truncated() {
        // 全部落在同一 URI，只受符号数上限约束。
        let items: Vec<Value> = (0..(MAX_WORKSPACE_SYMBOLS + 5))
            .map(|i| symbol(&format!("S{i}"), "file:///repo/A.java", i as u64))
            .collect();
        let got = extract_workspace_symbols(&Value::Array(items));
        assert!(got.truncated);
        assert_eq!(got.symbols.len(), MAX_WORKSPACE_SYMBOLS);
    }

    #[test]
    fn non_array_response_is_empty() {
        let got = extract_workspace_symbols(&json!({ "unexpected": true }));
        assert!(got.symbols.is_empty());
        assert!(!got.truncated);
    }

    #[test]
    fn empty_query_is_rejected_and_whitespace_is_trimmed() {
        assert!(normalize_query("  ").is_err());
        assert!(normalize_query("").is_err());
        assert_eq!(
            normalize_query("  String  ").expect("valid query"),
            "String"
        );
    }

    /// preauth 记账集合 = 结果中不同 URI（去重、保序）；这是命令层唯一记账来源。
    #[test]
    fn distinct_uris_dedupes_and_preserves_first_seen_order() {
        let raw = json!([
            symbol("A", "file:///a.java", 1),
            symbol("B", "file:///a.java", 2),
            symbol("C", "file:///b.java", 3)
        ]);
        let got = extract_workspace_symbols(&raw);
        assert_eq!(
            got.distinct_uris(),
            vec!["file:///a.java", "file:///b.java"]
        );
    }

    /// 截断只在「还有可定位结果被丢弃」时置真：第 201 项是畸形条目不算截断。
    #[test]
    fn malformed_overflow_item_does_not_report_truncation() {
        let mut items: Vec<Value> = (0..MAX_WORKSPACE_SYMBOLS)
            .map(|i| symbol(&format!("S{i}"), "file:///a.java", i as u64))
            .collect();
        items.push(json!({ "unexpected": true }));
        let got = extract_workspace_symbols(&Value::Array(items));
        assert!(!got.truncated, "畸形条目不是被上限丢弃的可定位结果");
    }
}
