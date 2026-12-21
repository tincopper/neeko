//! 工具标题渲染 —— **所有 agent 适配器共用的唯一实现**。
//!
//! opencode 1.x / 2.x 与 pi rpc 的工具事件形状完全不同：
//!
//! | 协议 | 名字 | 输入 |
//! | --- | --- | --- |
//! | opencode V1 `message.part.updated` | `part.tool` | `part.state.input` |
//! | opencode V2 `session.tool.called` | 缓存自 `session.tool.input.started.name` | `data.input` |
//! | pi rpc `tool_execution_start` | `toolName` | `args` |
//!
//! 但「bash 显示完整命令 / read 显示路径 / task 显示 `Type Task: desc`」这些
//! **呈现规则与协议无关**。放在这里而不是各写一份：不同 agent / 版本的
//! 用户看到的是同一张卡片，行为分叉就是「换个 agent 工具卡片长得不一样」这种
//! 说不清的差异（实测：pi 的 `read` / `edit` 只给工具名 → 卡片显示 `read read`、
//! edit 卡片没有路径）。

use serde_json::Value;

/// Human-readable tool title derived from the tool name + its input.
///
/// 入参刻意拆成 `(tool, input)` 而不是整个事件：各协议的载荷形状不同
/// （V1 是 `{tool, state:{input}}`，V2 是 `{name}` + `{input}` 分两个事件，
/// pi 是 `{toolName, args}`），但「怎么把 input 渲染成标题」这件事完全一致
/// —— 那部分才是本函数的职责。
pub(super) fn tool_title(tool: &str, input: Option<&Value>) -> String {
    match tool {
        "task" => task_title(input),
        "todowrite" => todo_title(input),
        "bash" | "run_command" => {
            command_from_input(input).unwrap_or_else(|| path_title(tool, input))
        }
        // 搜索类工具的「做了什么」是模式串，路径只是范围；优先展示 pattern。
        "grep" | "find" | "search" | "glob" => {
            first_string(input, &["pattern", "filePath", "path", "file"])
                .unwrap_or(tool)
                .to_string()
        }
        _ => path_title(tool, input),
    }
}

/// 普通工具标题：优先取「命令 / 路径 / 文件」字段，否则回落工具名。
fn path_title(tool: &str, input: Option<&Value>) -> String {
    first_string(input, &["command", "filePath", "path", "file", "pattern"])
        .unwrap_or(tool)
        .to_string()
}

/// task (subagent spawn) → `Type Task: desc`（对齐 opencode TUI 的 `{type} Task`）。
fn task_title(input: Option<&Value>) -> String {
    let sub_type = first_string(input, &["subagent_type"]).unwrap_or("general");
    match first_string(input, &["description"]) {
        Some(desc) => format!("{sub_type} Task: {desc}"),
        None => format!("{sub_type} Task"),
    }
}

/// todowrite → `N todos`（对齐 opencode 完成态 title）。
fn todo_title(input: Option<&Value>) -> String {
    match input
        .and_then(|i| i.get("todos"))
        .and_then(Value::as_array)
        .map(Vec::len)
    {
        Some(count) => format!("{count} todos"),
        None => "todo".to_string(),
    }
}

/// 从 input 按给定顺序取第一个非空字符串字段。
fn first_string<'a>(input: Option<&'a Value>, keys: &[&str]) -> Option<&'a str> {
    keys.iter().find_map(|key| {
        input
            .and_then(|i| i.get(*key))
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
    })
}

/// 从 bash 工具的 input 提取命令字符串：`command`（string 或数组）、
/// `script`、`cmd`。均缺省时返回 `None`（调用方回退到工具名）。
fn command_from_input(input: Option<&Value>) -> Option<String> {
    let i = input?;
    if let Some(v) = i.get("command") {
        match v {
            Value::String(s) if !s.is_empty() => return Some(s.clone()),
            Value::Array(arr) => {
                let parts: Vec<&str> = arr.iter().filter_map(Value::as_str).collect();
                if !parts.is_empty() {
                    return Some(parts.join(" "));
                }
            }
            _ => {}
        }
    }
    first_string(Some(i), &["script", "cmd"]).map(str::to_string)
}
