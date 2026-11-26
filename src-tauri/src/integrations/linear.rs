//! Linear Personal API Key integration.
//!
//! # 密钥路径
//!
//! `linear_connect(apiKey)` → 校验 → GraphQL `viewer` 验证 → **验证成功后**才写 keychain。
//! 失败时旧密钥保持可用（不覆盖、不删除）。前端永远拿不到密钥：所有命令只返回
//! [`IntegrationState`]，不含 token、不含 `Authorization` 头。
//!
//! # 为什么每次存取都过一次 `spawn_blocking`
//!
//! `SecretStore` 的端口是**同步**的（OS keychain 就是阻塞 API：macOS 可能弹授权框，
//! Linux 走 D-Bus 往返）。本模块的每个入口都是 `async`，若在 future 里直接调用端口，
//! 就把「等待钥匙串」压在了 Tokio worker 上（红线 3 的假异步）。所以三处存取
//! （读 / 写 / 删）统一经 [`SecretStoreExt`] 落到阻塞池。
//!
//! # 为什么错误信息要脱敏
//!
//! reqwest 的错误里可能带上请求头或 URL query。本模块只把**状态码 + 归一化分类**带出去
//! （见 [`classify_linear_error`]），原始 body 不进错误串 —— 否则一次日志转发就把密钥
//! 写进了 `~/.neeko/neeko.log`。

use std::sync::Arc;

use anyhow::Result;
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::platform::secret_store::{SecretError, SecretStore};

/// Keychain account name for the Linear API key.
pub const LINEAR_ACCOUNT: &str = "linear.api_key";

/// Linear GraphQL endpoint (fixed; never user-supplied).
pub const LINEAR_ENDPOINT: &str = "https://api.linear.app/graphql";

/// 单次请求上限：列表类查询必须有界（红线 4）。
pub const LINEAR_PAGE_LIMIT: u32 = 50;

/// 非敏感连接状态。**没有 token 字段**，这是契约而不是巧合。
///
/// # 为什么 `rename_all_fields` 不能省
///
/// `rename_all` 只改 **variant 名**，struct variant 的**字段名**要另用
/// `rename_all_fields`。少了它 wire 上是 `account_label` 而 TS 声明 `accountLabel`
/// —— 前端读到 `undefined`，静默丢掉账户名（判据 `serializes_camel_case_fields`，
/// 同源事故见 `live_sessions::entry::SessionAttribution`）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum IntegrationState {
    /// 尚未配置。
    #[serde(rename = "notConfigured")]
    NotConfigured {
        /// 可见说明。
        message: String,
    },
    /// 已连接（只带安全展示名）。
    Connected {
        /// 安全展示名（viewer name / email 的脱敏形态）。
        #[serde(skip_serializing_if = "Option::is_none")]
        account_label: Option<String>,
    },
    /// 已配置但密钥无效。
    Invalid {
        /// 可见原因。
        message: String,
    },
    /// 探测失败（网络 / 服务端 / 凭据后端不可用）。
    Error {
        /// 可见原因（已脱敏）。
        message: String,
    },
}

impl IntegrationState {
    /// Not configured (no secret stored).
    #[must_use]
    pub fn not_configured() -> Self {
        Self::NotConfigured {
            message: "Linear API key is not configured".to_string(),
        }
    }

    /// 非敏感状态 → 一句话（错误通道用；`Connected` 不该走到这里）。
    #[must_use]
    pub fn message(&self) -> String {
        match self {
            Self::NotConfigured { message }
            | Self::Invalid { message }
            | Self::Error { message } => message.clone(),
            Self::Connected { .. } => "Linear is connected".to_string(),
        }
    }
}

/// `viewer` 查询结果（只取安全字段）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LinearViewer {
    /// Display name.
    pub name: String,
    /// Email (may be absent).
    pub email: Option<String>,
}

/// 把 GraphQL/HTTP 失败归一化成**不含密钥**的一句话。
#[must_use]
pub fn classify_linear_error(status: Option<u16>, body: &str) -> IntegrationState {
    match status {
        Some(401) | Some(403) => IntegrationState::Invalid {
            message: "Linear API key is invalid or lacks access".to_string(),
        },
        Some(429) => IntegrationState::Error {
            message: "Linear rate limit reached; try again later".to_string(),
        },
        Some(code) if code >= 500 => IntegrationState::Error {
            message: format!("Linear server error ({code})"),
        },
        Some(code) => IntegrationState::Error {
            message: format!("Linear request failed ({code})"),
        },
        None => {
            let lowered = body.to_ascii_lowercase();
            if lowered.contains("authentication") || lowered.contains("unauthorized") {
                IntegrationState::Invalid {
                    message: "Linear API key is invalid or lacks access".to_string(),
                }
            } else {
                IntegrationState::Error {
                    message: "Could not reach Linear".to_string(),
                }
            }
        }
    }
}

/// 同步端口 → 阻塞池的**唯一**适配点（红线 3）。
///
/// 三个方法都是 `async`，内部只做 `spawn_blocking` + join 错误归一化。调用方因此
/// 永远不需要知道「钥匙串是阻塞的」这件事 —— 那是本模块的知识。
trait SecretStoreExt {
    /// 读（`None` = 未存）。
    async fn read(&self, account: &str) -> Result<Option<String>, SecretError>;
    /// 写（覆盖）。
    async fn write(&self, account: &str, secret: &str) -> Result<(), SecretError>;
    /// 删（幂等）。
    async fn remove(&self, account: &str) -> Result<(), SecretError>;
}

/// join 失败（任务 panic / 被取消）也是「凭据操作失败」，不是「未配置」。
fn join_failed(err: tokio::task::JoinError) -> SecretError {
    SecretError::Failed(format!("blocking task join error: {err}"))
}

impl SecretStoreExt for Arc<dyn SecretStore> {
    async fn read(&self, account: &str) -> Result<Option<String>, SecretError> {
        let store = Arc::clone(self);
        let account = account.to_string();
        tokio::task::spawn_blocking(move || store.get(&account))
            .await
            .map_err(join_failed)?
    }

    async fn write(&self, account: &str, secret: &str) -> Result<(), SecretError> {
        let store = Arc::clone(self);
        let account = account.to_string();
        let secret = secret.to_string();
        tokio::task::spawn_blocking(move || store.set(&account, &secret))
            .await
            .map_err(join_failed)?
    }

    async fn remove(&self, account: &str) -> Result<(), SecretError> {
        let store = Arc::clone(self);
        let account = account.to_string();
        tokio::task::spawn_blocking(move || store.delete(&account))
            .await
            .map_err(join_failed)?
    }
}

/// Linear API client bound to a secret store.
///
/// 持 `Arc` 而不是 `&dyn`：阻塞池要求 `'static` 闭包，借用无法跨 `spawn_blocking`。
pub struct LinearClient {
    store: Arc<dyn SecretStore>,
}

impl LinearClient {
    /// Bind a client to a secret store.
    #[must_use]
    pub fn new(store: Arc<dyn SecretStore>) -> Self {
        Self { store }
    }

    /// 当前密钥（不返回给前端，只在本模块内使用）。
    async fn api_key(&self) -> Result<Option<String>, SecretError> {
        self.store.read(LINEAR_ACCOUNT).await
    }

    /// 验证给定密钥（connect 用；不写入）。
    pub async fn validate(&self, api_key: &str) -> IntegrationState {
        match fetch_viewer(api_key).await {
            Ok(Some(viewer)) => IntegrationState::Connected {
                account_label: Some(display_label(&viewer)),
            },
            Ok(None) => classify_linear_error(None, ""),
            Err(state) => state,
        }
    }

    /// 验证并保存。**只有验证成功才写入**；失败保留旧密钥。
    pub async fn connect(&self, api_key: &str) -> IntegrationState {
        let trimmed = api_key.trim();
        if trimmed.is_empty() {
            return IntegrationState::Invalid {
                message: "Linear API key is empty".to_string(),
            };
        }
        let state = self.validate(trimmed).await;
        if matches!(state, IntegrationState::Connected { .. }) {
            if let Err(e) = self.store.write(LINEAR_ACCOUNT, trimmed).await {
                return IntegrationState::Error {
                    message: format!("Could not save the Linear API key: {e}"),
                };
            }
        }
        state
    }

    /// 当前状态（有密钥则验证一次）。
    pub async fn status(&self) -> IntegrationState {
        match self.api_key().await {
            Ok(None) => IntegrationState::not_configured(),
            Ok(Some(key)) => self.validate(&key).await,
            Err(e) => IntegrationState::Error {
                message: format!("Could not read the Linear API key: {e}"),
            },
        }
    }

    /// 删除密钥（幂等）。
    pub async fn disconnect(&self) -> IntegrationState {
        match self.store.remove(LINEAR_ACCOUNT).await {
            Ok(()) => IntegrationState::not_configured(),
            Err(e) => IntegrationState::Error {
                message: format!("Could not remove the Linear API key: {e}"),
            },
        }
    }

    /// 读取只读工作项（无密钥时返回 `Invalid`，绝不发匿名请求）。
    pub async fn list_work_items(&self, limit: u32) -> Result<Vec<LinearIssue>, IntegrationState> {
        let key = match self.api_key().await {
            Ok(Some(key)) => key,
            Ok(None) => return Err(IntegrationState::not_configured()),
            Err(e) => {
                return Err(IntegrationState::Error {
                    message: format!("Could not read the Linear API key: {e}"),
                })
            }
        };
        fetch_issues(&key, limit.clamp(1, LINEAR_PAGE_LIMIT)).await
    }
}

/// 脱敏展示名：有名字用名字，没有就退回邮箱 @ 前的部分；都没有就用固定串。
///
/// 三段是**互斥回退**，用 `match` 表达比连续 `if let` 更短（红线 7 的边界形态）。
fn display_label(viewer: &LinearViewer) -> String {
    let name = viewer.name.trim();
    if !name.is_empty() {
        return name.to_string();
    }
    let local = viewer
        .email
        .as_deref()
        .and_then(|email| email.split('@').next())
        .unwrap_or_default();
    if local.is_empty() {
        "Linear account".to_string()
    } else {
        local.to_string()
    }
}

/// 只读工作项（字段与 Tasks 视图模型对齐）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinearIssue {
    /// Stable Linear id.
    pub id: String,
    /// Human identifier (e.g. `ENG-123`).
    pub identifier: String,
    /// Title.
    pub title: String,
    /// Workflow state name (`Todo` / `In Progress` / `Done` …).
    pub state: String,
    /// Assignee display name.
    pub assignee: Option<String>,
    /// Label names.
    pub labels: Vec<String>,
    /// Creation timestamp (ISO 8601).
    pub created_at: String,
    /// Update timestamp (ISO 8601).
    pub updated_at: String,
    /// Issue URL.
    pub url: String,
}

/// GraphQL: viewer identity (验证密钥).
const VIEWER_QUERY: &str = "query Viewer { viewer { name email } }";

/// GraphQL: read-only issue list.
fn issues_query(limit: u32) -> String {
    format!(
        "query Issues {{ issues(first: {limit}) {{ nodes {{ id identifier title url createdAt updatedAt state {{ name }} assignee {{ name }} labels {{ nodes {{ name }} }} }} }} }}"
    )
}

/// POST a GraphQL query and return the `data` object.
async fn graphql(api_key: &str, query: &str) -> Result<serde_json::Value, IntegrationState> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|_| IntegrationState::Error {
            message: "Could not create an HTTP client".to_string(),
        })?;

    let response = client
        .post(LINEAR_ENDPOINT)
        .header(reqwest::header::AUTHORIZATION, api_key)
        .json(&json!({ "query": query }))
        .send()
        .await
        .map_err(|e| classify_linear_error(None, &e.to_string()))?;

    let status = response.status().as_u16();
    let body = response.text().await.unwrap_or_default();

    if status != 200 {
        return Err(classify_linear_error(Some(status), &body));
    }

    let parsed: serde_json::Value =
        serde_json::from_str(&body).map_err(|_| IntegrationState::Error {
            message: "Linear returned an unreadable response".to_string(),
        })?;

    if let Some(errors) = parsed.get("errors").and_then(serde_json::Value::as_array) {
        if !errors.is_empty() {
            let first = errors[0]
                .get("message")
                .and_then(serde_json::Value::as_str)
                .unwrap_or_default();
            return Err(classify_linear_error(None, first));
        }
    }

    parsed
        .get("data")
        .cloned()
        .ok_or_else(|| IntegrationState::Error {
            message: "Linear returned no data".to_string(),
        })
}

/// `viewer` 查询。`Ok(None)` = 响应结构不对（调用方按通用错误处理）。
async fn fetch_viewer(api_key: &str) -> Result<Option<LinearViewer>, IntegrationState> {
    let data = graphql(api_key, VIEWER_QUERY).await?;
    let Some(viewer) = data.get("viewer") else {
        return Ok(None);
    };
    let name = viewer
        .get("name")
        .and_then(serde_json::Value::as_str)
        .unwrap_or_default()
        .to_string();
    let email = viewer
        .get("email")
        .and_then(serde_json::Value::as_str)
        .map(str::to_string);
    Ok(Some(LinearViewer { name, email }))
}

/// Issue 列表查询 + 映射。缺字段降级为空值，不 unwrap。
async fn fetch_issues(api_key: &str, limit: u32) -> Result<Vec<LinearIssue>, IntegrationState> {
    let data = graphql(api_key, &issues_query(limit)).await?;
    let nodes = data
        .get("issues")
        .and_then(|i| i.get("nodes"))
        .and_then(serde_json::Value::as_array)
        .cloned()
        .unwrap_or_default();

    Ok(nodes
        .iter()
        .map(|node| LinearIssue {
            id: text_of(node, "id"),
            identifier: text_of(node, "identifier"),
            title: text_of(node, "title"),
            state: node
                .get("state")
                .map(|s| text_of(s, "name"))
                .unwrap_or_default(),
            assignee: node.get("assignee").map(|a| text_of(a, "name")),
            labels: node
                .get("labels")
                .and_then(|l| l.get("nodes"))
                .and_then(serde_json::Value::as_array)
                .map(|labels| {
                    labels
                        .iter()
                        .map(|l| text_of(l, "name"))
                        .filter(|n| !n.is_empty())
                        .collect()
                })
                .unwrap_or_default(),
            created_at: text_of(node, "createdAt"),
            updated_at: text_of(node, "updatedAt"),
            url: text_of(node, "url"),
        })
        .collect())
}

fn text_of(value: &serde_json::Value, key: &str) -> String {
    value
        .get(key)
        .and_then(serde_json::Value::as_str)
        .unwrap_or_default()
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::platform::secret_store::InMemorySecretStore;

    fn client() -> (LinearClient, Arc<InMemorySecretStore>) {
        let store = Arc::new(InMemorySecretStore::new());
        (
            LinearClient::new(Arc::clone(&store) as Arc<dyn SecretStore>),
            store,
        )
    }

    #[tokio::test]
    async fn empty_key_is_rejected_without_touching_the_store() {
        let (client, store) = client();
        let state = client.connect("   ").await;
        assert!(matches!(state, IntegrationState::Invalid { .. }));
        assert_eq!(store.get(LINEAR_ACCOUNT).unwrap(), None);
    }

    #[tokio::test]
    async fn status_reports_not_configured_without_a_secret() {
        let (client, _store) = client();
        assert_eq!(client.status().await, IntegrationState::not_configured());
    }

    #[tokio::test]
    async fn disconnect_is_idempotent() {
        let (client, store) = client();
        store.set(LINEAR_ACCOUNT, "key").unwrap();
        assert_eq!(
            client.disconnect().await,
            IntegrationState::not_configured()
        );
        assert_eq!(
            client.disconnect().await,
            IntegrationState::not_configured()
        );
        assert_eq!(store.get(LINEAR_ACCOUNT).unwrap(), None);
    }

    #[tokio::test]
    async fn list_work_items_never_sends_an_anonymous_request() {
        let (client, _store) = client();
        let err = client.list_work_items(10).await.unwrap_err();
        assert_eq!(err, IntegrationState::not_configured());
    }

    /// 端口适配层必须真的把同步存取移到阻塞池：没有 Tokio reactor 时，直接调用端口
    /// 会在 `spawn_blocking` 上 panic。这条钉住的是「不再在 async 里直调同步端口」。
    #[test]
    fn secret_access_requires_a_runtime() {
        let (client, _store) = client();
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            futures::executor::block_on(client.status())
        }));
        assert!(
            result.is_err(),
            "若这里没 panic，说明存取又回到了同步直调（红线 3）"
        );
    }

    #[test]
    fn classifies_auth_errors_as_invalid() {
        assert!(matches!(
            classify_linear_error(Some(401), ""),
            IntegrationState::Invalid { .. }
        ));
        assert!(matches!(
            classify_linear_error(Some(403), ""),
            IntegrationState::Invalid { .. }
        ));
    }

    #[test]
    fn classifies_server_errors_without_leaking_body() {
        let state = classify_linear_error(Some(500), "secret-looking-body");
        let message = match state {
            IntegrationState::Error { message } => message,
            other => panic!("expected Error, got {other:?}"),
        };
        assert!(!message.contains("secret-looking-body"));
        assert!(message.contains("500"));
    }

    #[test]
    fn label_prefers_name_then_email_then_fallback() {
        assert_eq!(
            display_label(&LinearViewer {
                name: "Tin".into(),
                email: Some("tin@example.com".into())
            }),
            "Tin"
        );
        assert_eq!(
            display_label(&LinearViewer {
                name: String::new(),
                email: Some("tin@example.com".into())
            }),
            "tin"
        );
        assert_eq!(
            display_label(&LinearViewer {
                name: "   ".into(),
                email: Some("@example.com".into())
            }),
            "Linear account"
        );
        assert_eq!(
            display_label(&LinearViewer {
                name: String::new(),
                email: None
            }),
            "Linear account"
        );
    }

    #[test]
    fn issue_query_is_bounded() {
        let query = issues_query(LINEAR_PAGE_LIMIT);
        assert!(query.contains(&format!("first: {LINEAR_PAGE_LIMIT}")));
    }

    /// 断言的是**真实 JSON 键**（不是 Rust 字段名）：`rename_all` 只改 variant 名，
    /// 少了 `rename_all_fields` 时类型仍能编译，只有前端读 `accountLabel` 才拿到
    /// `undefined`（账户名静默丢失）。同源事故见 `live_sessions::entry`。
    #[test]
    fn serializes_camel_case_fields() {
        let json = serde_json::to_value(IntegrationState::Connected {
            account_label: Some("Tin".into()),
        })
        .unwrap();
        assert_eq!(json["kind"], "connected");
        assert_eq!(json["accountLabel"], "Tin");
        assert!(json.get("account_label").is_none());
    }

    #[test]
    fn state_serializes_without_any_secret_field() {
        let json = serde_json::to_string(&IntegrationState::Connected {
            account_label: Some("Tin".into()),
        })
        .unwrap();
        assert!(json.contains("connected"));
        assert!(!json.to_ascii_lowercase().contains("key"));
        assert!(!json.to_ascii_lowercase().contains("token"));
    }

    #[test]
    fn message_of_each_variant_is_human_readable() {
        assert_eq!(
            IntegrationState::not_configured().message(),
            "Linear API key is not configured"
        );
        assert_eq!(
            IntegrationState::Invalid {
                message: "bad".into()
            }
            .message(),
            "bad"
        );
        assert_eq!(
            IntegrationState::Connected {
                account_label: None
            }
            .message(),
            "Linear is connected"
        );
    }
}
