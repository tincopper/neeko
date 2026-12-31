//! [`GitHubPrProvider`]：类型定义、构造与 [`PrProvider`] 实现（`gh` CLI 探测 / PR 列表与详情 /
//! 写操作 / 评论与审查评论读写）。
//!

use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use async_trait::async_trait;

use crate::common::executor::factory::ExecTarget;
use crate::common::git::gh::GhCli;
use crate::common::git::pr::PrProvider;
use crate::project::types::{
    PRComment, PRCommit, PRFileChange, PRInfo, PRListItem, PRMergeResult, PRReviewComment, PrLabel,
};

use super::json::{
    parse_comment_response, parse_issue_comment, parse_review_comment_response,
    parse_review_comments_response, parse_review_to_comment,
};

// ─── Trait Implementation ────────────────────────────────────────────────

/// GitHub pull request provider backed by the `gh` CLI.
pub struct GitHubPrProvider {
    /// Path to the local git repository.
    pub(super) repo_path: PathBuf,
    /// Execution target (local, WSL, or SSH remote).
    pub(super) target: ExecTarget,
}

impl GitHubPrProvider {
    /// Create a new `GitHubPrProvider` for the given repository and execution target.
    #[must_use]
    pub fn new(repo_path: &Path, target: &ExecTarget) -> Self {
        Self {
            repo_path: repo_path.to_path_buf(),
            target: target.clone(),
        }
    }
}

#[async_trait]
impl PrProvider for GitHubPrProvider {
    fn name(&self) -> &'static str {
        "GitHub"
    }

    async fn is_installed(&self) -> bool {
        GhCli::new(&self.repo_path, &self.target)
            .is_installed()
            .await
    }

    async fn is_authenticated(&self) -> bool {
        GhCli::new(&self.repo_path, &self.target)
            .is_authenticated()
            .await
    }

    async fn list_prs(&self, state: &str, limit: usize) -> Result<Vec<PRListItem>> {
        let cli = GhCli::new(&self.repo_path, &self.target);
        let mut result: Vec<PRListItem> = cli.run_json(&[
            "pr",
            "list",
            "--json",
            "number,title,state,author,headRefName,baseRefName,createdAt,isCrossRepository,headRepositoryOwner,labels,comments,assignees",
            "--state",
            state,
            "--limit",
            &limit.to_string(),
        ]).await?;
        for item in &mut result {
            item.comment_count = item.comments.len() as u64;
        }
        Ok(result)
    }

    async fn list_repo_labels(&self) -> Result<Vec<PrLabel>> {
        let cli = GhCli::new(&self.repo_path, &self.target);
        cli.run_json(&["label", "list", "--json", "name,color", "--limit", "200"])
            .await
    }

    async fn list_repo_authors(&self) -> Result<Vec<String>> {
        let cli = GhCli::new(&self.repo_path, &self.target);
        let items: Vec<serde_json::Value> = cli
            .run_json(&[
                "pr", "list", "--state", "all", "--limit", "1000", "--json", "author",
            ])
            .await?;
        let mut authors: Vec<String> = items
            .iter()
            .filter_map(|v| {
                v.get("author").and_then(|a| {
                    if let Some(s) = a.as_str() {
                        Some(s.to_string())
                    } else if let Some(obj) = a.as_object() {
                        obj.get("login").and_then(|l| l.as_str()).map(String::from)
                    } else {
                        None
                    }
                })
            })
            .collect();
        authors.sort();
        authors.dedup();
        Ok(authors)
    }

    async fn view_pr(&self, pr_number: u64) -> Result<PRInfo> {
        let cli = GhCli::new(&self.repo_path, &self.target);
        let mut info: PRInfo = cli.run_json(&[
            "pr",
            "view",
            &pr_number.to_string(),
            "--json",
            "number,title,state,body,author,headRefName,baseRefName,url,createdAt,mergeable,mergeStateStatus,isDraft,isCrossRepository,statusCheckRollup,mergeCommit,mergedBy,mergedAt,closedAt",
        ]).await?;
        if info.closed_by.is_none() {
            info.closed_by = fetch_pr_closed_by(&self.repo_path, &self.target, pr_number)
                .await
                .ok()
                .flatten();
        }
        Ok(info)
    }

    async fn create_pr(
        &self,
        title: &str,
        body: &str,
        base: Option<&str>,
        draft: bool,
    ) -> Result<u64> {
        let cli = GhCli::new(&self.repo_path, &self.target);
        let mut args = vec!["pr", "create", "--title", title];
        if !body.is_empty() {
            args.extend_from_slice(&["--body", body]);
        }
        if let Some(b) = base {
            args.extend_from_slice(&["--base", b]);
        }
        if draft {
            args.push("--draft");
        }
        let stdout = cli.run(&args).await?;
        stdout
            .rsplit('/')
            .next()
            .and_then(|s| s.parse::<u64>().ok())
            .context("Failed to parse PR number from gh pr create output")
    }

    async fn merge_pr(&self, pr_number: u64, method: &str) -> Result<PRMergeResult> {
        if !["merge", "squash", "rebase"].contains(&method) {
            anyhow::bail!(
                "Invalid merge method '{}'. Use: merge, squash, or rebase",
                method
            );
        }
        let cli = GhCli::new(&self.repo_path, &self.target);
        let stdout = cli
            .run(&[
                "pr",
                "merge",
                &pr_number.to_string(),
                "--delete-branch",
                &format!("--{}", method),
            ])
            .await?;
        Ok(PRMergeResult {
            success: true,
            message: stdout,
        })
    }

    async fn close_pr(&self, pr_number: u64) -> Result<()> {
        let cli = GhCli::new(&self.repo_path, &self.target);
        cli.run(&["pr", "close", &pr_number.to_string()]).await?;
        Ok(())
    }

    async fn list_pr_files(&self, pr_number: u64) -> Result<Vec<PRFileChange>> {
        let cli = GhCli::new(&self.repo_path, &self.target);
        let value: serde_json::Value = cli
            .run_json(&["pr", "view", &pr_number.to_string(), "--json", "files"])
            .await?;
        let files = value
            .get("files")
            .and_then(|f| f.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|f| {
                        let path = f.get("path")?.as_str()?.to_string();
                        let additions = f.get("additions").and_then(|v| v.as_u64()).unwrap_or(0);
                        let deletions = f.get("deletions").and_then(|v| v.as_u64()).unwrap_or(0);
                        let change_type = f
                            .get("changeType")
                            .and_then(|v| v.as_str())
                            .unwrap_or("MODIFIED");
                        let status = match change_type {
                            "ADDED" => "added",
                            "REMOVED" => "removed",
                            "RENAMED" => "renamed",
                            _ => "modified",
                        };
                        Some(PRFileChange {
                            path,
                            status: status.to_string(),
                            additions,
                            deletions,
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        Ok(files)
    }

    async fn list_pr_commits(&self, pr_number: u64) -> Result<Vec<PRCommit>> {
        let cli = GhCli::new(&self.repo_path, &self.target);
        let value: serde_json::Value = cli
            .run_json(&["pr", "view", &pr_number.to_string(), "--json", "commits"])
            .await?;
        let commits = value
            .get("commits")
            .and_then(|c| c.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|c| {
                        let oid = c.get("oid")?.as_str()?.to_string();
                        let short_hash = oid.chars().take(7).collect();
                        let message_headline = c
                            .get("messageHeadline")
                            .and_then(|m| m.as_str())
                            .unwrap_or("")
                            .to_string();
                        let author_login = c
                            .get("authors")
                            .and_then(|a| a.as_array())
                            .and_then(|arr| arr.first())
                            .and_then(|a| a.get("login"))
                            .and_then(|l| l.as_str())
                            .unwrap_or("")
                            .to_string();
                        let authored_date = c
                            .get("authoredDate")
                            .and_then(|d| d.as_str())
                            .unwrap_or("")
                            .to_string();
                        Some(PRCommit {
                            hash: oid,
                            short_hash,
                            message: message_headline,
                            author: author_login,
                            timestamp: authored_date,
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        Ok(commits)
    }

    async fn list_pr_comments(&self, pr_number: u64) -> Result<Vec<PRComment>> {
        let cli = GhCli::new(&self.repo_path, &self.target);
        log::info!("[list_pr_comments] Loading comments for PR #{}", pr_number);

        let issue_comments: Vec<serde_json::Value> = cli
            .api_json(&format!("issues/{}/comments", pr_number), &[])
            .await?;
        let issue_count = issue_comments.len();
        let issue_comments: Vec<PRComment> = issue_comments
            .iter()
            .filter_map(parse_issue_comment)
            .collect();

        let reviews: Vec<serde_json::Value> = cli
            .api_json(&format!("pulls/{}/reviews", pr_number), &[])
            .await
            .unwrap_or_default();
        let review_count = reviews.len();
        let review_comments: Vec<PRComment> =
            reviews.iter().filter_map(parse_review_to_comment).collect();

        let mut all: Vec<PRComment> = issue_comments.into_iter().chain(review_comments).collect();
        all.sort_by(|a, b| a.created_at.cmp(&b.created_at));
        log::info!(
            "[list_pr_comments] Merged {} comments ({} issue + {} reviews)",
            all.len(),
            issue_count,
            review_count
        );
        Ok(all)
    }

    async fn add_pr_comment(&self, pr_number: u64, body: &str) -> Result<PRComment> {
        log::info!("[add_pr_comment] Adding comment to PR #{}", pr_number);
        let cli = GhCli::new(&self.repo_path, &self.target);
        let stdout = cli
            .api_run(
                &format!("issues/{}/comments", pr_number),
                &["--method", "POST", "--raw-field", &format!("body={}", body)],
            )
            .await?;
        parse_comment_response(&stdout)
    }

    async fn edit_pr_comment(
        &self,
        _pr_number: u64,
        comment_id: &str,
        body: &str,
    ) -> Result<PRComment> {
        let cli = GhCli::new(&self.repo_path, &self.target);
        let stdout = cli
            .api_run(
                &format!("issues/comments/{}", comment_id),
                &[
                    "--method",
                    "PATCH",
                    "--raw-field",
                    &format!("body={}", body),
                ],
            )
            .await?;
        parse_comment_response(&stdout)
    }

    async fn delete_pr_comment(&self, _pr_number: u64, comment_id: &str) -> Result<()> {
        let cli = GhCli::new(&self.repo_path, &self.target);
        cli.api_run(
            &format!("issues/comments/{}", comment_id),
            &["--method", "DELETE"],
        )
        .await?;
        Ok(())
    }

    async fn add_comment_reaction(
        &self,
        _pr_number: u64,
        comment_id: &str,
        emoji: &str,
    ) -> Result<()> {
        let cli = GhCli::new(&self.repo_path, &self.target);
        cli.api_run(
            &format!("issues/comments/{}/reactions", comment_id),
            &["--method", "POST", "--field", &format!("content={}", emoji)],
        )
        .await?;
        Ok(())
    }

    async fn add_pr_review_comment(
        &self,
        pr_number: u64,
        body: &str,
        path: &str,
        line: u64,
        side: &str,
    ) -> Result<PRReviewComment> {
        log::info!(
            "[add_pr_review_comment] PR #{} path={} line={} side={}",
            pr_number,
            path,
            line,
            side
        );
        let cli = GhCli::new(&self.repo_path, &self.target);
        let (owner, repo) = cli.repo_owner_name().await?;
        let commit_id = cli
            .run(&[
                "api",
                &format!("repos/{}/{}/pulls/{}", owner, repo, pr_number),
                "--jq",
                ".head.sha",
            ])
            .await?;
        let stdout = cli
            .api_run(
                &format!("pulls/{}/comments", pr_number),
                &[
                    "--method",
                    "POST",
                    "--field",
                    &format!("body={}", body),
                    "--field",
                    &format!("commit_id={}", commit_id),
                    "--field",
                    &format!("path={}", path),
                    "--field",
                    &format!("line={}", line),
                    "--field",
                    &format!("side={}", side),
                ],
            )
            .await?;
        let comment = parse_review_comment_response(&stdout)?;
        log::info!(
            "[add_pr_review_comment] Comment added successfully: id={}",
            comment.id
        );
        Ok(comment)
    }

    async fn list_pr_review_comments(&self, pr_number: u64) -> Result<Vec<PRReviewComment>> {
        log::info!("[list_pr_review_comments] Loading for PR #{}", pr_number);
        let cli = GhCli::new(&self.repo_path, &self.target);
        let stdout = cli
            .api_run(&format!("pulls/{}/comments", pr_number), &[])
            .await?;
        let comments = parse_review_comments_response(&stdout);
        log::info!(
            "[list_pr_review_comments] Loaded {} comments",
            comments.len()
        );
        Ok(comments)
    }
}

// ─── Helpers ──────────────────────────────────────────────────────────────

async fn fetch_pr_closed_by(
    repo_path: &Path,
    target: &ExecTarget,
    pr_number: u64,
) -> Result<Option<crate::project::types::Actor>> {
    let cli = GhCli::new(repo_path, target);
    let events: Vec<serde_json::Value> = cli
        .api_json(&format!("issues/{}/events", pr_number), &[])
        .await
        .unwrap_or_default();
    for event in &events {
        if event.get("event").and_then(|e| e.as_str()) != Some("closed") {
            continue;
        }
        let login = event.get("actor").and_then(|a| {
            a.as_str()
                .or_else(|| a.get("login").and_then(|l| l.as_str()))
                .map(String::from)
        });
        if let Some(login) = login {
            return Ok(Some(crate::project::types::Actor {
                login,
                avatar_url: None,
            }));
        }
    }
    Ok(None)
}
