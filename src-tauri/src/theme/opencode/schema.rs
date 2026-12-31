//! OpenCode 主题 JSON 结构体与序列化。

// ═══════════════════════════════════════════════════════════════════════════════
// 主题 JSON 生成
// ═══════════════════════════════════════════════════════════════════════════════

/// 通用主题结构体，减少重复
pub(super) struct ThemeColors {
    // 基础
    pub(super) primary: &'static str,
    pub(super) secondary: &'static str,
    pub(super) accent: &'static str,
    pub(super) error: &'static str,
    pub(super) warning: &'static str,
    pub(super) success: &'static str,
    pub(super) info: &'static str,
    pub(super) text: &'static str,
    pub(super) text_secondary: &'static str,
    pub(super) text_muted: &'static str,
    pub(super) background: &'static str,
    pub(super) background_panel: &'static str,
    pub(super) background_element: &'static str,
    pub(super) border: &'static str,
    pub(super) border_active: &'static str,
    pub(super) border_subtle: &'static str,
    // Diff
    pub(super) diff_added: &'static str,
    pub(super) diff_removed: &'static str,
    pub(super) diff_added_bg: &'static str,
    pub(super) diff_removed_bg: &'static str,
    // Syntax
    pub(super) syntax_comment: &'static str,
    pub(super) syntax_keyword: &'static str,
    pub(super) syntax_function: &'static str,
    pub(super) syntax_variable: &'static str,
    pub(super) syntax_string: &'static str,
    pub(super) syntax_number: &'static str,
    pub(super) syntax_type: &'static str,
    pub(super) syntax_operator: &'static str,
    pub(super) syntax_punctuation: &'static str,
}

pub(super) fn build_theme_json(c: &ThemeColors) -> serde_json::Value {
    let mut theme = serde_json::Map::new();

    // Required fields
    theme.insert("primary".into(), json_str(c.primary));
    theme.insert("secondary".into(), json_str(c.secondary));
    theme.insert("accent".into(), json_str(c.accent));
    theme.insert("text".into(), json_str(c.text));
    theme.insert("textMuted".into(), json_str(c.text_muted));
    theme.insert("background".into(), json_str(c.background));

    // Status
    theme.insert("error".into(), json_str(c.error));
    theme.insert("warning".into(), json_str(c.warning));
    theme.insert("success".into(), json_str(c.success));
    theme.insert("info".into(), json_str(c.info));

    // Layout
    theme.insert("backgroundPanel".into(), json_str(c.background_panel));
    theme.insert("backgroundElement".into(), json_str(c.background_element));
    theme.insert("border".into(), json_str(c.border));
    theme.insert("borderActive".into(), json_str(c.border_active));
    theme.insert("borderSubtle".into(), json_str(c.border_subtle));

    // Diff
    theme.insert("diffAdded".into(), json_str(c.diff_added));
    theme.insert("diffRemoved".into(), json_str(c.diff_removed));
    theme.insert("diffContext".into(), json_str(c.text_muted));
    theme.insert("diffHunkHeader".into(), json_str(c.text_secondary));
    theme.insert("diffHighlightAdded".into(), json_str(c.diff_added_bg));
    theme.insert("diffHighlightRemoved".into(), json_str(c.diff_removed_bg));
    theme.insert("diffAddedBg".into(), json_str(c.diff_added_bg));
    theme.insert("diffRemovedBg".into(), json_str(c.diff_removed_bg));
    theme.insert("diffContextBg".into(), json_str("none"));
    theme.insert("diffLineNumber".into(), json_str(c.text_muted));
    theme.insert("diffAddedLineNumberBg".into(), json_str(c.diff_added_bg));
    theme.insert(
        "diffRemovedLineNumberBg".into(),
        json_str(c.diff_removed_bg),
    );

    // Markdown
    theme.insert("markdownText".into(), json_str(c.text));
    theme.insert("markdownHeading".into(), json_str(c.primary));
    theme.insert("markdownLink".into(), json_str(c.primary));
    theme.insert("markdownLinkText".into(), json_str(c.secondary));
    theme.insert("markdownCode".into(), json_str(c.secondary));
    theme.insert("markdownBlockQuote".into(), json_str(c.text_secondary));
    theme.insert("markdownEmph".into(), json_str(c.accent));
    theme.insert("markdownStrong".into(), json_str(c.text));
    theme.insert("markdownHorizontalRule".into(), json_str(c.border));
    theme.insert("markdownListItem".into(), json_str(c.primary));
    theme.insert("markdownListEnumeration".into(), json_str(c.accent));
    theme.insert("markdownImage".into(), json_str(c.primary));
    theme.insert("markdownImageText".into(), json_str(c.secondary));
    theme.insert("markdownCodeBlock".into(), json_str(c.secondary));

    // Syntax
    theme.insert("syntaxComment".into(), json_str(c.syntax_comment));
    theme.insert("syntaxKeyword".into(), json_str(c.syntax_keyword));
    theme.insert("syntaxFunction".into(), json_str(c.syntax_function));
    theme.insert("syntaxVariable".into(), json_str(c.syntax_variable));
    theme.insert("syntaxString".into(), json_str(c.syntax_string));
    theme.insert("syntaxNumber".into(), json_str(c.syntax_number));
    theme.insert("syntaxType".into(), json_str(c.syntax_type));
    theme.insert("syntaxOperator".into(), json_str(c.syntax_operator));
    theme.insert("syntaxPunctuation".into(), json_str(c.syntax_punctuation));

    let mut root = serde_json::Map::new();
    root.insert("$schema".into(), json_str("https://opencode.ai/theme.json"));
    root.insert("theme".into(), serde_json::Value::Object(theme));

    serde_json::Value::Object(root)
}

fn json_str(s: &str) -> serde_json::Value {
    serde_json::Value::String(s.to_string())
}
