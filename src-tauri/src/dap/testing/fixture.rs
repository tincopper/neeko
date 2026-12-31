use super::super::backends::BackendRegistry;
use super::super::breakpoints::BreakpointStore;
use super::super::context::DapContext;
use super::super::session::DapSession;
use super::super::sessions::SessionRegistry;
use super::adapter::FakeAdapter;
use super::helpers::go_launch_config;
use super::sink::RecordingSink;
use crate::common::executor::factory::ExecTarget;
use crate::common::testing::plain_project_state;
use crate::AppStateWrapper;

/// **用例模块级别**的夹具：就地装配四个协作者 + `DapContext`。
///
/// 存在的理由（架构基本原则的口径是「核心 service 能**单独**测试）：`launch` /
/// `breakpoints::service` 的测试不该经 `DapManager` 门面 —— 那会让门面为了可测性
/// 长出测试专用 API，也让断言绑在转调层而不是被测算例上。用它之后：
/// `let out = launch::start_language_debug(&f.ctx(), sink, request).await;`
pub struct DapFixture {
    /// 项目上下文（隔离的 `~/.neeko`）。
    pub state: AppStateWrapper,
    /// 已注册的项目 id。
    pub project_id: String,
    /// 会话注册表（就地实例，与组合根同型）。
    pub sessions: SessionRegistry,
    /// 断点仓储（就地实例）。
    pub breakpoints: BreakpointStore,
    /// 语言编排后端注册表（就地实例；`f.backends.register(..)` 注入 fake）。
    pub backends: BackendRegistry,
}

impl DapFixture {
    /// 注册一个项目并装配四个协作者。
    #[must_use]
    pub fn new(tmp: &tempfile::TempDir) -> Self {
        let (state, project_id) = plain_project_state(tmp);
        Self {
            state,
            project_id,
            sessions: SessionRegistry::new(),
            breakpoints: BreakpointStore::new(),
            backends: BackendRegistry::new(),
        }
    }

    /// 借用成用例上下文。
    #[must_use]
    pub fn ctx(&self) -> DapContext<'_> {
        DapContext {
            state: &self.state,
            sessions: &self.sessions,
            breakpoints: &self.breakpoints,
            backends: &self.backends,
        }
    }

    /// 塞一个真实会话（对着假适配器完成握手）并返回其 id。
    ///
    /// 下发路径需要真实 `session.kind()` 与真实 `setBreakpoints` 往返。
    pub async fn with_session(&self, adapter: &FakeAdapter) -> String {
        let session = DapSession::connect(
            adapter.addr(),
            RecordingSink::new(),
            self.project_id.clone(),
            "/proj".to_string(),
            ExecTarget::Local,
            go_launch_config("Go"),
            Vec::new(),
        )
        .await
        .expect("fixture: connect session");
        let id = session.session_id.clone();
        self.sessions.insert(session).await;
        id
    }
}
