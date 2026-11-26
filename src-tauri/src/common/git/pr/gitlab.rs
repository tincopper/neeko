//! GitLab merge-request provider backed by the `glab` CLI.
//!
//! # 只读
//!
//! 本期能力 = list / view / probe（PRD：Provider 写操作不在范围内）。`create_pr` /
//! `merge_pr` / comment 系列一律返回 `not supported`，不伪造成功。
//!
//! # 字段映射
//!
//! `glab` 的 JSON 与 `gh` 不同（`iid` 而非 `number`、`opened` 而非 `OPEN`、
//! `source_branch` 而非 `headRefName`）。映射集中在本文件，缺字段一律降级为
//! 空值/`0`，不用 `unwrap` —— 上游字段改名时界面仍可用，只是少一列信息。

use std::path::{Path, PathBuf};

use anyhow::Result;
use async_trait::async_trait;
use serde_json::Value;

use crate::common::executor::factory::ExecTarget;
use crate::common::git::glab::GlabCli;
use crate::common::git::pr::PrProvider;
use crate::project::types::{
    Actor, PRComment, PRCommit, PRFileChange, PRInfo, PRListItem, PRMergeResult, PRReviewComment,
    PrLabel,
};

/// 只读能力的统一错误文案（写操作不实现）。
const READ_ONLY: &str = "GitLab provider is read-only in this version";

/// `glab label list` 的分页上限。
///
/// 与 `list_prs` 的 `--per-page` 不是同一个量：标签是仓库级配置（几十个量级），
/// 一次取满比按需分页便宜。单独命名是为了让「为什么这里不是调用方的 limit」可读。
const LABEL_PAGE_LIMIT: usize = 200;

/// GitLab merge-request provider backed by the `glab` CLI.
pub struct GitLabPrProvider {
    repo_path: PathBuf,
    target: ExecTarget,
}

impl GitLabPrProvider {
    /// Create a new `GitLabPrProvider`.
    #[must_use]
    pub fn new(repo_path: &Path, target: &ExecTarget) -> Self {
        Self {
            repo_path: repo_path.to_path_buf(),
            target: target.clone(),
        }
    }

    fn cli(&self) -> GlabCli {
        GlabCli::new(&self.repo_path, &self.target)
    }
}

/// 取 JSON 字符串字段；非字符串（含缺失）返回空串。
fn text(value: &Value, key: &str) -> String {
    value
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string()
}

/// 取 `{ "username": ... }` / `{ "name": ... }` 这类嵌套对象的显示名。
fn person(value: Option<&Value>) -> String {
    let Some(person) = value else {
        return String::new();
    };
    if let Some(name) = person.as_str() {
        return name.to_string();
    }
    for key in ["username", "name", "login"] {
        if let Some(text) = person.get(key).and_then(Value::as_str) {
            return text.to_string();
        }
    }
    String::new()
}

/// 嵌套人物对象 → `Actor`；显示名为空时返回 `None`（不伪造 actor）。
fn actor_of(value: Option<&Value>) -> Option<Actor> {
    let login = person(value);
    if login.is_empty() {
        None
    } else {
        Some(Actor {
            login,
            avatar_url: None,
        })
    }
}

/// `glab` 的 `state` 词表 → 与 GitHub DTO 对齐的词表（前端按大写比较）。
///
/// `opened` 是 glab 的「开着的 MR」，映射成 `OPEN`；`merged` / `closed` 原样。
fn normalize_state(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "opened" | "open" => "OPEN".to_string(),
        "merged" => "MERGED".to_string(),
        "closed" | "locked" => "CLOSED".to_string(),
        other => other.to_ascii_uppercase(),
    }
}

fn labels_of(value: &Value) -> Vec<PrLabel> {
    value
        .get("labels")
        .and_then(Value::as_array)
        .map(|labels| {
            labels
                .iter()
                .filter_map(|label| {
                    let name = text(label, "name");
                    if name.is_empty() {
                        return None;
                    }
                    Some(PrLabel {
                        name,
                        color: text(label, "color"),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// `glab mr list -F json` 的一项 → `PRListItem`（纯函数，单测直测）。
#[must_use]
pub fn glab_mr_to_list_item(value: &Value) -> PRListItem {
    let number = value
        .get("iid")
        .or_else(|| value.get("number"))
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let assignees = value
        .get("assignees")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .filter_map(|a| {
                    let login = person(Some(a));
                    if login.is_empty() {
                        None
                    } else {
                        Some(serde_json::json!({ "login": login }))
                    }
                })
                .collect()
        })
        .unwrap_or_default();

    PRListItem {
        number,
        title: text(value, "title"),
        state: normalize_state(&text(value, "state")),
        author: person(value.get("author")),
        head_ref_name: text(value, "source_branch"),
        base_ref_name: text(value, "target_branch"),
        created_at: text(value, "created_at"),
        is_cross_repository: false,
        head_repository_owner: String::new(),
        labels: labels_of(value),
        comments: Vec::new(),
        comment_count: value
            .get("user_notes_count")
            .and_then(Value::as_u64)
            .unwrap_or(0),
        assignees,
    }
}

/// `glab mr view -F json` → `PRInfo`（纯函数，单测直测）。
#[must_use]
pub fn glab_mr_to_info(value: &Value) -> PRInfo {
    let state = normalize_state(&text(value, "state"));
    PRInfo {
        number: value
            .get("iid")
            .or_else(|| value.get("number"))
            .and_then(Value::as_u64)
            .unwrap_or(0),
        title: text(value, "title"),
        state,
        body: value
            .get("description")
            .and_then(Value::as_str)
            .map(str::to_string),
        author: person(value.get("author")),
        head_ref_name: text(value, "source_branch"),
        base_ref_name: text(value, "target_branch"),
        url: text(value, "web_url"),
        created_at: text(value, "created_at"),
        mergeable: None,
        merge_state_status: None,
        is_draft: value
            .get("draft")
            .and_then(Value::as_bool)
            .or_else(|| value.get("work_in_progress").and_then(Value::as_bool))
            .unwrap_or(false),
        is_cross_repository: false,
        status_check_rollup: None,
        merge_commit: None,
        merged_by: actor_of(value.get("merged_by")),
        closed_by: actor_of(value.get("closed_by")),
        merged_at: value
            .get("merged_at")
            .and_then(Value::as_str)
            .map(str::to_string),
        closed_at: value
            .get("closed_at")
            .and_then(Value::as_str)
            .map(str::to_string),
    }
}

/// `state` 参数 → `glab mr list` 的状态开关。
fn state_flags(state: &str) -> Vec<&'static str> {
    match state.trim().to_ascii_lowercase().as_str() {
        "all" => vec!["--all"],
        "merged" => vec!["--merged"],
        "closed" => vec!["--closed"],
        _ => Vec::new(),
    }
}

#[async_trait]
impl PrProvider for GitLabPrProvider {
    fn name(&self) -> &'static str {
        "GitLab"
    }

    async fn is_installed(&self) -> bool {
        self.cli().is_installed().await
    }

    async fn is_authenticated(&self) -> bool {
        self.cli().is_authenticated().await
    }

    async fn list_prs(&self, state: &str, limit: usize) -> Result<Vec<PRListItem>> {
        let per_page = limit.to_string();
        let mut args = vec!["mr", "list", "-F", "json", "--per-page", &per_page];
        args.extend(state_flags(state));
        let rows: Vec<Value> = self.cli().run_json(&args).await?;
        Ok(rows.iter().map(glab_mr_to_list_item).collect())
    }

    async fn view_pr(&self, pr_number: u64) -> Result<PRInfo> {
        let value: Value = self
            .cli()
            .run_json(&["mr", "view", &pr_number.to_string(), "-F", "json"])
            .await?;
        Ok(glab_mr_to_info(&value))
    }

    async fn list_repo_labels(&self) -> Result<Vec<PrLabel>> {
        let per_page = LABEL_PAGE_LIMIT.to_string();
        let rows: Vec<Value> = self
            .cli()
            .run_json(&["label", "list", "-F", "json", "--per-page", &per_page])
            .await?;
        Ok(rows
            .iter()
            .filter_map(|label| {
                let name = text(label, "name");
                if name.is_empty() {
                    return None;
                }
                Some(PrLabel {
                    name,
                    color: text(label, "color"),
                })
            })
            .collect())
    }

    async fn list_repo_authors(&self) -> Result<Vec<String>> {
        // 与其余 12 个未实现方法**同一语义**：`bail!` 而不是 `Ok(vec![])`。
        // 返回空列表会让作者筛选器渲染成「这个仓库没有任何作者」—— 那是一个看起来
        // 正常、实际在说谎的状态（`general.md` §5「失败可解释」）。
        anyhow::bail!("{READ_ONLY}")
    }

    async fn create_pr(
        &self,
        _title: &str,
        _body: &str,
        _base: Option<&str>,
        _draft: bool,
    ) -> Result<u64> {
        anyhow::bail!("{READ_ONLY}")
    }

    async fn merge_pr(&self, _pr_number: u64, _method: &str) -> Result<PRMergeResult> {
        anyhow::bail!("{READ_ONLY}")
    }

    async fn close_pr(&self, _pr_number: u64) -> Result<()> {
        anyhow::bail!("{READ_ONLY}")
    }

    async fn list_pr_files(&self, _pr_number: u64) -> Result<Vec<PRFileChange>> {
        anyhow::bail!("{READ_ONLY}")
    }

    async fn list_pr_commits(&self, _pr_number: u64) -> Result<Vec<PRCommit>> {
        anyhow::bail!("{READ_ONLY}")
    }

    async fn list_pr_comments(&self, _pr_number: u64) -> Result<Vec<PRComment>> {
        anyhow::bail!("{READ_ONLY}")
    }

    async fn add_pr_comment(&self, _pr_number: u64, _body: &str) -> Result<PRComment> {
        anyhow::bail!("{READ_ONLY}")
    }

    async fn edit_pr_comment(
        &self,
        _pr_number: u64,
        _comment_id: &str,
        _body: &str,
    ) -> Result<PRComment> {
        anyhow::bail!("{READ_ONLY}")
    }

    async fn delete_pr_comment(&self, _pr_number: u64, _comment_id: &str) -> Result<()> {
        anyhow::bail!("{READ_ONLY}")
    }

    async fn add_comment_reaction(
        &self,
        _pr_number: u64,
        _comment_id: &str,
        _emoji: &str,
    ) -> Result<()> {
        anyhow::bail!("{READ_ONLY}")
    }

    async fn add_pr_review_comment(
        &self,
        _pr_number: u64,
        _body: &str,
        _path: &str,
        _line: u64,
        _side: &str,
    ) -> Result<PRReviewComment> {
        anyhow::bail!("{READ_ONLY}")
    }

    async fn list_pr_review_comments(&self, _pr_number: u64) -> Result<Vec<PRReviewComment>> {
        anyhow::bail!("{READ_ONLY}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mr() -> Value {
        serde_json::json!({
            "iid": 42,
            "title": "Add GitLab provider",
            "state": "opened",
            "author": { "username": "tincopper" },
            "source_branch": "feat/gitlab",
            "target_branch": "main",
            "created_at": "2026-11-26T10:00:00Z",
            "labels": [{ "name": "feature", "color": "#428BCA" }],
            "assignees": [{ "username": "tincopper" }],
            "user_notes_count": 3
        })
    }

    #[test]
    fn maps_glab_mr_to_list_item() {
        let item = glab_mr_to_list_item(&mr());
        assert_eq!(item.number, 42);
        assert_eq!(item.title, "Add GitLab provider");
        assert_eq!(item.state, "OPEN");
        assert_eq!(item.author, "tincopper");
        assert_eq!(item.head_ref_name, "feat/gitlab");
        assert_eq!(item.base_ref_name, "main");
        assert_eq!(item.labels.len(), 1);
        assert_eq!(item.labels[0].name, "feature");
        assert_eq!(item.comment_count, 3);
        assert_eq!(item.assignees.len(), 1);
        assert_eq!(item.assignees[0]["login"], "tincopper");
    }

    #[test]
    fn normalizes_glab_states() {
        assert_eq!(normalize_state("opened"), "OPEN");
        assert_eq!(normalize_state("merged"), "MERGED");
        assert_eq!(normalize_state("closed"), "CLOSED");
        assert_eq!(normalize_state("locked"), "CLOSED");
        assert_eq!(normalize_state("weird"), "WEIRD");
    }

    #[test]
    fn missing_fields_degrade_instead_of_panicking() {
        let item = glab_mr_to_list_item(&serde_json::json!({}));
        assert_eq!(item.number, 0);
        assert_eq!(item.title, "");
        assert_eq!(item.state, "");
        assert!(item.labels.is_empty());
        assert!(item.assignees.is_empty());
    }

    #[test]
    fn maps_mr_detail_fields() {
        let info = glab_mr_to_info(&serde_json::json!({
            "iid": 7,
            "title": "Fix",
            "state": "merged",
            "description": "body",
            "author": { "username": "a" },
            "source_branch": "s",
            "target_branch": "t",
            "web_url": "https://gitlab.com/o/r/-/merge_requests/7",
            "created_at": "2026-11-26T10:00:00Z",
            "merged_at": "2026-11-27T10:00:00Z",
            "merged_by": { "username": "b" },
            "draft": true
        }));
        assert_eq!(info.number, 7);
        assert_eq!(info.state, "MERGED");
        assert_eq!(info.body.as_deref(), Some("body"));
        assert_eq!(info.url, "https://gitlab.com/o/r/-/merge_requests/7");
        assert_eq!(info.merged_at.as_deref(), Some("2026-11-27T10:00:00Z"));
        assert!(info.is_draft);
        assert_eq!(info.merged_by.expect("merged_by").login, "b");
    }

    #[test]
    fn state_flags_match_glab_cli() {
        assert_eq!(state_flags("all"), vec!["--all"]);
        assert_eq!(state_flags("merged"), vec!["--merged"]);
        assert_eq!(state_flags("closed"), vec!["--closed"]);
        assert!(state_flags("open").is_empty());
    }
}
