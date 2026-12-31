//! Pi 主题 JSON 的 51 色 token 结构与序列化。

use serde_json::json;

// ═══════════════════════════════════════════════════════════════════════════════
// 主题 JSON 生成
// ═══════════════════════════════════════════════════════════════════════════════

/// Pi 主题 51 色 token 结构体
pub(super) struct PiThemeColors {
    pub(super) name: &'static str,
    // vars section (可复用变量定义)
    pub(super) vars: &'static [(&'static str, &'static str)],
    // Core UI (11)
    pub(super) accent: &'static str,
    pub(super) border: &'static str,
    pub(super) border_accent: &'static str,
    pub(super) border_muted: &'static str,
    pub(super) success: &'static str,
    pub(super) error: &'static str,
    pub(super) warning: &'static str,
    pub(super) muted: &'static str,
    pub(super) dim: &'static str,
    pub(super) text: &'static str,
    pub(super) thinking_text: &'static str,
    // Backgrounds & Content (11)
    pub(super) selected_bg: &'static str,
    pub(super) user_message_bg: &'static str,
    pub(super) user_message_text: &'static str,
    pub(super) custom_message_bg: &'static str,
    pub(super) custom_message_text: &'static str,
    pub(super) custom_message_label: &'static str,
    pub(super) tool_pending_bg: &'static str,
    pub(super) tool_success_bg: &'static str,
    pub(super) tool_error_bg: &'static str,
    pub(super) tool_title: &'static str,
    pub(super) tool_output: &'static str,
    // Markdown (10)
    pub(super) md_heading: &'static str,
    pub(super) md_link: &'static str,
    pub(super) md_link_url: &'static str,
    pub(super) md_code: &'static str,
    pub(super) md_code_block: &'static str,
    pub(super) md_code_block_border: &'static str,
    pub(super) md_quote: &'static str,
    pub(super) md_quote_border: &'static str,
    pub(super) md_hr: &'static str,
    pub(super) md_list_bullet: &'static str,
    // Tool Diffs (3)
    pub(super) tool_diff_added: &'static str,
    pub(super) tool_diff_removed: &'static str,
    pub(super) tool_diff_context: &'static str,
    // Syntax Highlighting (9)
    pub(super) syntax_comment: &'static str,
    pub(super) syntax_keyword: &'static str,
    pub(super) syntax_function: &'static str,
    pub(super) syntax_variable: &'static str,
    pub(super) syntax_string: &'static str,
    pub(super) syntax_number: &'static str,
    pub(super) syntax_type: &'static str,
    pub(super) syntax_operator: &'static str,
    pub(super) syntax_punctuation: &'static str,
    // Thinking Level Borders (6)
    pub(super) thinking_off: &'static str,
    pub(super) thinking_minimal: &'static str,
    pub(super) thinking_low: &'static str,
    pub(super) thinking_medium: &'static str,
    pub(super) thinking_high: &'static str,
    pub(super) thinking_xhigh: &'static str,
    // Bash Mode (1)
    pub(super) bash_mode: &'static str,
    // Export (optional)
    pub(super) export_page_bg: &'static str,
    pub(super) export_card_bg: &'static str,
    pub(super) export_info_bg: &'static str,
}

pub(super) fn build_pi_theme_json(c: &PiThemeColors) -> serde_json::Value {
    // vars section
    let mut vars = serde_json::Map::new();
    for (key, val) in c.vars {
        vars.insert((*key).to_string(), json!(*val));
    }

    // colors section (all 51 tokens)
    let mut colors = serde_json::Map::new();
    // Core UI
    colors.insert("accent".into(), json!(c.accent));
    colors.insert("border".into(), json!(c.border));
    colors.insert("borderAccent".into(), json!(c.border_accent));
    colors.insert("borderMuted".into(), json!(c.border_muted));
    colors.insert("success".into(), json!(c.success));
    colors.insert("error".into(), json!(c.error));
    colors.insert("warning".into(), json!(c.warning));
    colors.insert("muted".into(), json!(c.muted));
    colors.insert("dim".into(), json!(c.dim));
    colors.insert("text".into(), json!(c.text));
    colors.insert("thinkingText".into(), json!(c.thinking_text));
    // Backgrounds & Content
    colors.insert("selectedBg".into(), json!(c.selected_bg));
    colors.insert("userMessageBg".into(), json!(c.user_message_bg));
    colors.insert("userMessageText".into(), json!(c.user_message_text));
    colors.insert("customMessageBg".into(), json!(c.custom_message_bg));
    colors.insert("customMessageText".into(), json!(c.custom_message_text));
    colors.insert("customMessageLabel".into(), json!(c.custom_message_label));
    colors.insert("toolPendingBg".into(), json!(c.tool_pending_bg));
    colors.insert("toolSuccessBg".into(), json!(c.tool_success_bg));
    colors.insert("toolErrorBg".into(), json!(c.tool_error_bg));
    colors.insert("toolTitle".into(), json!(c.tool_title));
    colors.insert("toolOutput".into(), json!(c.tool_output));
    // Markdown
    colors.insert("mdHeading".into(), json!(c.md_heading));
    colors.insert("mdLink".into(), json!(c.md_link));
    colors.insert("mdLinkUrl".into(), json!(c.md_link_url));
    colors.insert("mdCode".into(), json!(c.md_code));
    colors.insert("mdCodeBlock".into(), json!(c.md_code_block));
    colors.insert("mdCodeBlockBorder".into(), json!(c.md_code_block_border));
    colors.insert("mdQuote".into(), json!(c.md_quote));
    colors.insert("mdQuoteBorder".into(), json!(c.md_quote_border));
    colors.insert("mdHr".into(), json!(c.md_hr));
    colors.insert("mdListBullet".into(), json!(c.md_list_bullet));
    // Tool Diffs
    colors.insert("toolDiffAdded".into(), json!(c.tool_diff_added));
    colors.insert("toolDiffRemoved".into(), json!(c.tool_diff_removed));
    colors.insert("toolDiffContext".into(), json!(c.tool_diff_context));
    // Syntax
    colors.insert("syntaxComment".into(), json!(c.syntax_comment));
    colors.insert("syntaxKeyword".into(), json!(c.syntax_keyword));
    colors.insert("syntaxFunction".into(), json!(c.syntax_function));
    colors.insert("syntaxVariable".into(), json!(c.syntax_variable));
    colors.insert("syntaxString".into(), json!(c.syntax_string));
    colors.insert("syntaxNumber".into(), json!(c.syntax_number));
    colors.insert("syntaxType".into(), json!(c.syntax_type));
    colors.insert("syntaxOperator".into(), json!(c.syntax_operator));
    colors.insert("syntaxPunctuation".into(), json!(c.syntax_punctuation));
    // Thinking
    colors.insert("thinkingOff".into(), json!(c.thinking_off));
    colors.insert("thinkingMinimal".into(), json!(c.thinking_minimal));
    colors.insert("thinkingLow".into(), json!(c.thinking_low));
    colors.insert("thinkingMedium".into(), json!(c.thinking_medium));
    colors.insert("thinkingHigh".into(), json!(c.thinking_high));
    colors.insert("thinkingXhigh".into(), json!(c.thinking_xhigh));
    // Bash Mode
    colors.insert("bashMode".into(), json!(c.bash_mode));

    // export section
    let mut export = serde_json::Map::new();
    export.insert("pageBg".into(), json!(c.export_page_bg));
    export.insert("cardBg".into(), json!(c.export_card_bg));
    export.insert("infoBg".into(), json!(c.export_info_bg));

    // root
    let mut root = serde_json::Map::new();
    root.insert(
        "$schema".into(),
        json!("https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/src/modes/interactive/theme/theme-schema.json"),
    );
    root.insert("name".into(), json!(c.name));
    if !c.vars.is_empty() {
        root.insert("vars".into(), serde_json::Value::Object(vars));
    }
    root.insert("colors".into(), serde_json::Value::Object(colors));
    root.insert("export".into(), serde_json::Value::Object(export));

    serde_json::Value::Object(root)
}
