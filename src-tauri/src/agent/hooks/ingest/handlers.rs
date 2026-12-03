//! `/hook/{source}` 的 handler 与路由组（design §3.4）。
//!
//! # 这里没有 HTTP 实现
//!
//! 解析 / body 上限 / 超时 / panic 兜底 / 并发 / 鉴权都在 [`crate::server`] 引擎里。
//! 本文件只有：状态、handler、把两者装成 [`RouteGroup`] 的工厂。
//!
//! handler 与投递分离：**上报** handler 的契约是「恒定 204」，投递（[`super::dispatch`]）
//! 有副作用、会阻塞。混在一起会让测试被迫二选一：要么起真 `AppHandle`（集成测试做不到），
//! 要么放弃断言投递。故状态持一个投递闭包：生产实现走阻塞池，测试实现是记录型 sink。
//!
//! 本组有两条路由，出站状态**各自只有一种**（这是两者唯一的共同点，也是唯一不能漂移的东西）：
//!
//! | 路由 | 出站 | 为什么 |
//! | --- | --- | --- |
//! | `POST /hook/{source}` | 永远 204 | 调用方是 CLI 子进程，800ms 预算，不能被错误信号干扰 |
//! | `GET /hook/{source}/session-name` | 永远 200 + JSON | 调用方要区分「没有名字」与「实例太旧」 |

use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::rejection::QueryRejection;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use crate::common::runtime::AppRuntime;
use crate::server::{FailurePolicy, RouteGroup};

use super::dispatch;
use super::event::HookEvent;
use super::validation;

/// 投递闭包：`(source, event) -> ()`，可跨线程共享。
pub type Deliver = dyn Fn(&str, HookEvent) + Send + Sync;

/// 名字解析器：`neeko_session_id → 应该写回 CLI 的会话名`。
///
/// 这是 [`Deliver`] 的**拉取对偶**：上报是「CLI 告诉 Neeko」，这里是「CLI 问 Neeko」。
/// 两者都由组合根装配具体实现 —— ingest 层只认识这个抽象，不认识 live_sessions
/// （否则 `agent` 与 `live_sessions` 就互指了）。
///
/// `None` = 不要碰 CLI 的命名（用户没在本应用里改名 / 会话未知）。
pub type NameResolver = dyn Fn(&str) -> Option<String> + Send + Sync;

/// 路由组状态：投递闭包 + 名字解析器（token 不进路由组 —— 鉴权只在门外做）。
#[derive(Clone)]
pub struct HookState {
    deliver: Arc<Deliver>,
    resolver: Arc<NameResolver>,
}

/// 生产入口：构造 hooks 路由组（该组自己声明 fail-open）。
///
/// `sinks` 由组合根装配（`app/boot.rs`）：本层只把它们交给引擎侧的投递闭包，
/// 不关心有哪些消费者。`resolver` 同理 —— 它是消费方向反过来的一条，仍然是抽象。
#[must_use]
pub fn route_group(
    app: AppHandle,
    runtime: Arc<AppRuntime>,
    sinks: Vec<dispatch::HookSink>,
    resolver: Arc<NameResolver>,
) -> RouteGroup {
    route_group_with(
        dispatch::via_blocking_pool(app, runtime, sinks),
        move |session_id: &str| resolver(session_id),
    )
}

/// **测试缝（AC2）**：注入投递闭包与解析器，引擎 / 门 / 策略 / handler / 校验与生产入口完全同源。
///
/// 集成测试是独立 crate、无 `tauri::test` feature、构造不出 `AppHandle` —— 用本入口
/// + 记录型 sink 断言「投递 / 不投递」，走真引擎真 socket。
#[must_use]
pub fn route_group_with(
    deliver: impl Fn(&str, HookEvent) + Send + Sync + 'static,
    resolver: impl Fn(&str) -> Option<String> + Send + Sync + 'static,
) -> RouteGroup {
    let state = HookState {
        deliver: Arc::new(deliver),
        resolver: Arc::new(resolver),
    };
    let router = Router::new()
        .route("/hook/{source}", post(ingest_hook))
        .route("/hook/{source}/session-name", get(session_name))
        .with_state(state);
    RouteGroup {
        name: "hooks",
        policy: FailurePolicy::FailOpen,
        router,
    }
}

/// `POST /hook/{source}` —— wire 契约见 design §6。
///
/// 只做三件事：取 path 与 body（axum 已解析，含 body 上限）→ 调校验 → 恒 204。
/// **没有 403 分支**：拒绝发生在鉴权门；handler 若能返回 403，就等于允许某些组绕过门。
async fn ingest_hook(
    State(state): State<HookState>,
    Path(source): Path<String>,
    body: Bytes,
) -> Response {
    validation::validate(&source, &body, |registered, event| {
        (state.deliver)(registered, event);
    });
    StatusCode::NO_CONTENT.into_response()
}

/// `GET /hook/{source}/session-name?session=<neeko_session_id>` —— **名字的反向通道**。
///
/// 模板（pi / omp 扩展）在回合边界问一句「这一行该叫什么」，然后调 CLI 自己的改名 API。
/// 端点只做查表，不产生任何副作用，因此无需限流也无须知道调用者是谁。
///
/// # 为什么恒 `200 {"name": …}` 而不是 204
///
/// 调用方要区分「没有名字」与「端点不存在 / 实例太旧」：前者是常态（不是每条会话都被
/// 用户改过名），后者应该静默 —— 两者都不能当成「把 CLI 的名字清空」。`null` 是明确的
/// 「别碰」，而 204 需要调用方靠 body 为空去猜。框架级异常（panic / 超时）仍由引擎
/// 该组的 fail-open 策略归一化，调用方对两种形态都静默。
///
/// # 「恒 200」包括**畸形的 query**
///
/// `Query` 抽取器的拒绝是 400（axum 的既有行为），那会成为本路由的第二种出站状态：
/// 一个 bug 的模板（`?session[]=x`）就会看到 400，而它按契约只该看到 `null`。所以这里
/// 接 `Result<Query<…>, QueryRejection>` 并把拒绝归一成「没有名字」。
///
/// # `source` 必须过白名单
///
/// 未登记的 source 不可能是本应用拉起的 CLI（见 `validation::registered_source` 的
/// 「二进制早于新 CLI 行」），给它 `null` 而不是名字 —— 与上报侧「未知 source 丢弃」
/// 同一纪律，避免多出一条**未登记的读路径**。这条不记 warn：查询没有答案不是故障，
/// 而上报被丢弃是（warn 留在 POST 侧，诊断面只有一处）。
async fn session_name(
    State(state): State<HookState>,
    Path(source): Path<String>,
    query: Result<Query<SessionNameQuery>, QueryRejection>,
) -> Response {
    let name = match query {
        Ok(Query(query)) => validation::registered_source(&source)
            .and(query.session.as_deref())
            .map(str::trim)
            .filter(|id| !id.is_empty())
            .and_then(|session_id| (state.resolver)(session_id)),
        // 畸形 query 不是错误信号（模板只用 `res.ok` + `body.name`），归一到「没有名字」。
        Err(_) => None,
    };
    Json(SessionNameResponse { name }).into_response()
}

/// 查询参数（`?session=<neeko session id>`）。
#[derive(Deserialize)]
struct SessionNameQuery {
    session: Option<String>,
}

/// 回包：`{"name": "…"}` / `{"name": null}`。
#[derive(Serialize)]
struct SessionNameResponse {
    name: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 组声明：fail-open + 稳定的组名（日志/测试用）。
    #[test]
    fn route_group_declares_fail_open_and_stable_name() {
        let group = route_group_with(|_, _| {}, |_| None);
        assert_eq!(group.name, "hooks");
        assert_eq!(group.policy, FailurePolicy::FailOpen);
    }
}
