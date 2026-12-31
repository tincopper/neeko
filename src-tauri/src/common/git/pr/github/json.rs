//! `gh` JSON 响应 → 领域类型的映射（纯函数，无 I/O）。
//!

use anyhow::{Context, Result};

use crate::project::types::{PRComment, PRReviewComment};

pub(super) fn parse_issue_comment(v: &serde_json::Value) -> Option<PRComment> {
    let id = v.get("id")?.as_u64()?.to_string();
    let author = v.get("user")?.get("login")?.as_str()?.to_string();
    let author_avatar = v.get("user")?.get("avatar_url")?.as_str().map(String::from);
    let body = v.get("body")?.as_str()?.to_string();
    let created_at = v.get("created_at")?.as_str()?.to_string();
    let updated_at = v.get("updated_at")?.as_str().map(String::from);
    Some(PRComment {
        id,
        author,
        author_avatar,
        body,
        created_at,
        updated_at,
        reactions: None,
    })
}

fn state_label(state: &str) -> &'static str {
    match state {
        "APPROVED" => "✅ Approved",
        "CHANGES_REQUESTED" => "🔴 Changes requested",
        "COMMENTED" => "💬 Reviewed",
        _ => "📝 Reviewed",
    }
}

pub(super) fn parse_review_to_comment(v: &serde_json::Value) -> Option<PRComment> {
    let id = v.get("id")?.as_u64()?.to_string();
    let author = v.get("user")?.get("login")?.as_str()?.to_string();
    let author_avatar = v.get("user")?.get("avatar_url")?.as_str().map(String::from);
    let body = v.get("body")?.as_str().unwrap_or("").to_string();
    let state = v.get("state")?.as_str().unwrap_or("").to_string();
    let submitted_at = v.get("submitted_at")?.as_str()?.to_string();
    let display_body = if body.is_empty() {
        state_label(&state).to_string()
    } else {
        format!("{}:\n\n{}", state_label(&state), body)
    };
    Some(PRComment {
        id,
        author,
        author_avatar,
        body: display_body,
        created_at: submitted_at.clone(),
        updated_at: Some(submitted_at),
        reactions: None,
    })
}

pub(super) fn parse_comment_response(stdout: &str) -> Result<PRComment> {
    let v: serde_json::Value =
        serde_json::from_str(stdout).context("Failed to parse PR comment response")?;
    Ok(PRComment {
        id: v
            .get("id")
            .and_then(|i| i.as_u64())
            .map(|i| i.to_string())
            .unwrap_or_default(),
        author: v
            .get("user")
            .and_then(|u| u.get("login"))
            .and_then(|l| l.as_str())
            .unwrap_or("unknown")
            .to_string(),
        author_avatar: v
            .get("user")
            .and_then(|u| u.get("avatar_url"))
            .and_then(|a| a.as_str())
            .map(String::from),
        body: v
            .get("body")
            .and_then(|b| b.as_str())
            .unwrap_or("")
            .to_string(),
        created_at: v
            .get("created_at")
            .and_then(|c| c.as_str())
            .unwrap_or("")
            .to_string(),
        updated_at: v
            .get("updated_at")
            .and_then(|u| u.as_str())
            .map(String::from),
        reactions: None,
    })
}

pub(super) fn parse_review_comment_response(stdout: &str) -> Result<PRReviewComment> {
    let v: serde_json::Value =
        serde_json::from_str(stdout).context("Failed to parse PR review comment response")?;
    Ok(PRReviewComment {
        id: v
            .get("id")
            .and_then(|i| i.as_u64())
            .map(|i| i.to_string())
            .unwrap_or_default(),
        author: v
            .get("user")
            .and_then(|u| u.get("login"))
            .and_then(|l| l.as_str())
            .unwrap_or("unknown")
            .to_string(),
        author_avatar: v
            .get("user")
            .and_then(|u| u.get("avatar_url"))
            .and_then(|a| a.as_str())
            .map(String::from),
        body: v
            .get("body")
            .and_then(|b| b.as_str())
            .unwrap_or("")
            .to_string(),
        path: v
            .get("path")
            .and_then(|p| p.as_str())
            .unwrap_or("")
            .to_string(),
        line: v.get("line").and_then(|l| l.as_u64()).unwrap_or(0),
        side: v
            .get("side")
            .and_then(|s| s.as_str())
            .unwrap_or("RIGHT")
            .to_string(),
        commit_id: v
            .get("commit_id")
            .and_then(|c| c.as_str())
            .unwrap_or("")
            .to_string(),
        created_at: v
            .get("created_at")
            .and_then(|c| c.as_str())
            .unwrap_or("")
            .to_string(),
        updated_at: v
            .get("updated_at")
            .and_then(|u| u.as_str())
            .map(String::from),
    })
}

pub(super) fn parse_review_comments_response(stdout: &str) -> Vec<PRReviewComment> {
    let values: Vec<serde_json::Value> = match serde_json::from_str(stdout) {
        Ok(v) => v,
        Err(e) => {
            log::warn!("[list_pr_review_comments] Failed to parse: {}", e);
            return vec![];
        }
    };
    values
        .into_iter()
        .filter_map(|v| {
            let id = v.get("id")?.as_u64()?.to_string();
            let author = v.get("user")?.get("login")?.as_str()?.to_string();
            let author_avatar = v.get("user")?.get("avatar_url")?.as_str().map(String::from);
            let body = v.get("body")?.as_str()?.to_string();
            let path = v.get("path")?.as_str()?.to_string();
            let line = v.get("line")?.as_u64()?;
            let side = v.get("side")?.as_str().unwrap_or("RIGHT").to_string();
            let commit_id = v.get("commit_id")?.as_str()?.to_string();
            let created_at = v.get("created_at")?.as_str()?.to_string();
            let updated_at = v.get("updated_at")?.as_str().map(String::from);
            Some(PRReviewComment {
                id,
                author,
                author_avatar,
                body,
                path,
                line,
                side,
                commit_id,
                created_at,
                updated_at,
            })
        })
        .collect()
}
