//! Pi rpc 进程层：spawn、NDJSON 行读写、请求/响应配对。
//!
//! # 三条通道
//!
//! ```text
//! ① 命令（我们 → pi）   {"type":"prompt","id":"<uuid>","message":"…"}
//! ② 响应（pi → 我们）   {"type":"response","id":"<uuid>","success":bool,"data":…}
//! ③ 事件（pi → 我们）   无 id 的其它 JSON
//! ```
//!
//! 判别只看两条：`type == "response"` **且** 有 `id` → 响应；否则 → 事件。
//! 响应按 id 配对后**不进事件流** —— 混进去会让前端把 `get_state` 的回包
//! 当成一条对话事件渲染出来。

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};
use tokio::sync::{mpsc, oneshot, Mutex};

use crate::common::error::AppError;
use crate::common::executor::factory::ExecTarget;
use crate::core::exec;

use super::io::{append_stderr, launch_args, spawn_reader, spawn_stderr_reader, StderrSink};

/// 辅助命令（`get_state` 之类）的默认超时。
///
/// `prompt` 不用这个 —— 它等到 `agent_settled`，可能几分钟。
const AUX_TIMEOUT: Duration = Duration::from_secs(5);

/// 进程已结束（stdout 关闭）时，在途/新发请求的统一错误文案。
///
/// 比 `response channel closed` 可读：用户能看出是**进程没了**而不是协议错误。
const PROCESS_ENDED: &str = "pi rpc: process ended before responding";

/// 一条已建立的 pi rpc 连接。
pub struct PiRpcProcess {
    /// 写通道：命令序列化后逐行写入。
    stdin: Arc<Mutex<crate::common::executor::BoxAsyncWrite>>,
    /// 响应等待者：id → 一次性发送端。
    pending: Arc<Mutex<HashMap<String, oneshot::Sender<Value>>>>,
    /// 事件出口（**一次取走**）。
    ///
    /// 不留在本结构里长期持有：`PiRpcProcess` 是 `Arc` 共享给请求 pump 的（它需要
    /// `&self` 发命令），但事件流的是**单消费者**语义（只有 `AgentSession::next` 读）。
    /// 把单消费者资源放在多所有者容器里，就必然要用锁跨 `await` 或依赖「调用方
    /// 恰好不并发」的隐式约定 —— 两者都是把正确性寄望于外部。
    ///
    /// 所以连接只做「交出一次」：[`Self::take_events`]，之后由 `PiSession` 独占。
    events: std::sync::Mutex<Option<mpsc::Receiver<Value>>>,
    /// 强制终止（`KillFn` 本身可重复调用；这里仍加一个布尔避免重复投递）。
    killed: std::sync::atomic::AtomicBool,
    kill_fn: crate::common::executor::KillFn,
    /// 读循环是否已停止（stdout 关闭 **或** 事件消费端离开，见 [`spawn_reader`]）。
    ///
    /// # 为什么光有 `pending.clear()` 不够
    ///
    /// `clear()` 只能救「进程退出**时**正在等」的那一批。pi 失败退出很快
    /// （`--session <不存在>` → 立即 exit 1），于是握手第一条请求可能在
    /// 读循环**已经结束之后**才发出 —— 它永远等不到有人来 drop 它的 sender，
    /// 只能等满 `AUX_TIMEOUT`(5s)，报一句假的「超时」。
    ///
    /// 这个标志让那条请求在注册之后立刻看到「进程已结束」并快速失败。
    pub(super) ended: Arc<std::sync::atomic::AtomicBool>,
    /// stderr 尾部与「已排空」信号（见 [`StderrSink`]）。
    pub(super) stderr: Arc<StderrSink>,
}

impl PiRpcProcess {
    /// Spawn `pi --mode rpc --no-themes` 并开始读循环。
    ///
    /// `extra` 是用户在 agent 配置里写的 `args`（如 `--provider foo`），原样透传 ——
    /// 忽略等于用户的配置静默不生效，与 `AcpAdapter` / `DeepSeekHarnessAdapter` 一致。
    ///
    /// # 顺序：适配器参数放**最后**
    ///
    /// pi 解析重复选项是**后写者胜**（实测：`--mode json --mode rpc` → rpc；
    /// `--mode rpc --mode json` → json）。用户在启动参数里写 `--mode json`
    /// 就会把整条通道从 rpc 切成 json，协议层直接失效且没有任何报错。
    /// 所以我们自己的 `--mode rpc` 必须压在用户参数**之后**。
    ///
    /// 其余参数不受影响（pi 的 `[options]` 之间不敏感），用户照常能传
    /// `--provider` 之类。
    ///
    /// `--no-themes`：rpc 模式拿不到主题，加载它只是拖慢启动。
    pub async fn spawn(
        command: &str,
        cwd: &str,
        extra: &[&str],
        env: &[(&str, &str)],
    ) -> Result<Self, AppError> {
        let args = launch_args(extra);
        let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();

        let child = exec::spawn(
            &ExecTarget::Local,
            command,
            &arg_refs,
            exec::SpawnSpec::new()
                .with_cwd(Some(cwd))
                .with_env(env)
                .kill_tree(),
        )
        .await
        .map_err(|e| {
            // ENOENT 时给可操作的提示，而不是让后面某次写 stdin 报 EPIPE。
            AppError::Io(format!(
                "failed to start `{command} --mode rpc`: {e}. \
                 Is pi installed and on PATH? (npm i -g @earendil-works/pi-coding-agent)"
            ))
        })?;

        let mut child = child;
        let (stdin, stdout, stderr) = child.take_stdio();
        let stdin = stdin.ok_or_else(|| AppError::Io("pi rpc: no stdin".into()))?;
        let stdout = stdout.ok_or_else(|| AppError::Io("pi rpc: no stdout".into()))?;

        // `into_wait_and_kill` 给出**可重复调用**的 kill 句柄。wait 必须有归属，
        // 否则进程退出后无人 reap（僵尸）。这里后台驱动它即可 —— 退出码对
        // NDJSON 协议没有用处，stdout 关闭已经是「进程没了」的信号。
        let (wait, kill_fn) = child.into_wait_and_kill();
        tokio::spawn(async move {
            let _ = wait.await;
        });

        let pending: Arc<Mutex<HashMap<String, oneshot::Sender<Value>>>> =
            Arc::new(Mutex::new(HashMap::new()));
        let (event_tx, events) = mpsc::channel(256);

        let ended = Arc::new(std::sync::atomic::AtomicBool::new(false));
        spawn_reader(stdout, Arc::clone(&pending), Arc::clone(&ended), event_tx);

        // stderr 不再丢弃：pi 把**失败原因**写在这里（`No session found matching
        // '<id>'`、auth 缺失、参数写错），而 NDJSON 通道只有 stdout。
        let stderr_sink = Arc::new(StderrSink::default());
        if let Some(stderr) = stderr {
            spawn_stderr_reader(stderr, Arc::clone(&stderr_sink));
        } else {
            stderr_sink
                .done
                .store(true, std::sync::atomic::Ordering::Relaxed);
        }

        Ok(Self {
            stdin: Arc::new(Mutex::new(stdin)),
            pending,
            events: std::sync::Mutex::new(Some(events)),
            killed: std::sync::atomic::AtomicBool::new(false),
            kill_fn,
            ended,
            stderr: stderr_sink,
        })
    }

    /// 测试夹具：用现成的流构造连接，不起真进程。
    ///
    /// `stdout` 是被读取的一侧（模拟 pi 的输出），返回的 `PiRpcProcess`
    /// 事件来源就是它。`stdin` 侧用 `sink()` 丢弃写入 —— 测试不关心发出的命令。
    #[cfg(test)]
    pub fn from_split(stdout: tokio::io::DuplexStream, stdin: tokio::io::DuplexStream) -> Self {
        Self::from_split_with_stderr(stdout, stdin, None)
    }

    /// 同 [`Self::from_split`]，额外接管一条假 stderr 流（用来验证错误装饰）。
    #[cfg(test)]
    pub fn from_split_with_stderr(
        stdout: tokio::io::DuplexStream,
        stdin: tokio::io::DuplexStream,
        stderr: Option<tokio::io::DuplexStream>,
    ) -> Self {
        Self::from_split_with_hooks(stdout, stdin, stderr, Self::noop_kill())
    }

    /// 全参夹具：`kill_fn` 注入让「进程到底有没有被回收」**可观测**。
    ///
    /// 存在的理由：[`Drop`] 契约的判据是「子进程被终止」，而进程内假连接没有真实
    /// pid，只能通过 kill 句柄被调用来观察。没有这个注入口，`Drop` 契约只能靠
    /// 读代码确认（本仓吃过「测试复制一遍逻辑，实现被改坏仍绿」的亏）。
    #[cfg(test)]
    pub fn from_split_with_hooks(
        stdout: tokio::io::DuplexStream,
        stdin: tokio::io::DuplexStream,
        stderr: Option<tokio::io::DuplexStream>,
        kill_fn: crate::common::executor::KillFn,
    ) -> Self {
        let pending: Arc<Mutex<HashMap<String, oneshot::Sender<Value>>>> =
            Arc::new(Mutex::new(HashMap::new()));
        let (event_tx, events) = mpsc::channel(64);
        let ended = Arc::new(std::sync::atomic::AtomicBool::new(false));
        spawn_reader(
            Box::pin(stdout),
            Arc::clone(&pending),
            Arc::clone(&ended),
            event_tx,
        );
        let stderr_tail = Arc::new(StderrSink::default());
        if let Some(stderr) = stderr {
            spawn_stderr_reader(Box::pin(stderr), Arc::clone(&stderr_tail));
        } else {
            stderr_tail
                .done
                .store(true, std::sync::atomic::Ordering::Relaxed);
        }
        Self {
            stdin: Arc::new(Mutex::new(
                Box::pin(stdin) as crate::common::executor::BoxAsyncWrite
            )),
            pending,
            events: std::sync::Mutex::new(Some(events)),
            killed: std::sync::atomic::AtomicBool::new(false),
            kill_fn,
            ended,
            stderr: stderr_tail,
        }
    }

    /// 夹具默认 kill 句柄：假连接没有真进程可杀。
    #[cfg(test)]
    fn noop_kill() -> crate::common::executor::KillFn {
        std::sync::Arc::new(|| Box::pin(async { Ok(()) }) as crate::common::executor::KillFuture)
    }

    /// 保留的 stderr 尾部（无内容时为空串）。
    ///
    /// 消费点是 [`Self::annotate`] —— 握手失败时把 pi 自己的原因附在错误上。
    pub fn stderr_tail(&self) -> String {
        self.stderr
            .tail
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    /// 把 pi 的 stderr 尾部附在错误上（无可附内容时原样返回）。
    ///
    /// # 为什么是 `async` 且有界等待
    ///
    /// 进程退出时 stdout 与 stderr **同时** EOF，但两个读循环是两个独立 task，
    /// 谁先被调度是不确定的。若在 stdout 先 EOF、stderr 尚未读到的瞬间就取尾部，
    /// 错误信息会**随机**丢掉 pi 的真实原因（`No session found matching '<id>'`），
    /// 而我们正是为了让原因可见才保留 stderr。
    ///
    /// 因此：尾部为空且进程已结束 → 有界等待 stderr 排空（进程已死，EOF 随即到来；
    /// 300ms 只是防病态情况挂住调用方的上限）。
    pub async fn annotate(&self, err: AppError) -> AppError {
        let mut tail = self.stderr_tail();
        if tail.trim().is_empty() && self.ended.load(std::sync::atomic::Ordering::Relaxed) {
            // **同步注册**唤醒再查标志：只创建 `notified()` 而不 poll **不算注册**，
            // 那时写入方的 `notify_waiters()` 会被丢弃 —— 于是白等满 300ms
            // （尾部其实早已写好）。`enable()` 让注册在 await 之前完成，配合写入方
            // 「先置 done、后 notify」的顺序，两种交错都不丢唤醒：
            // 注册先 → 被唤醒；置位先 → 下面的 `done` 检查直接跳过等待。
            let notified = self.stderr.settled.notified();
            tokio::pin!(notified);
            let _ = notified.as_mut().enable();
            if !self.stderr.done.load(std::sync::atomic::Ordering::Relaxed) {
                let _ = tokio::time::timeout(Duration::from_millis(300), notified.as_mut()).await;
            }
            tail = self.stderr_tail();
        }
        append_stderr(err, &tail)
    }

    /// 取走事件流的所有权（**只能成功一次**）。
    ///
    /// 调用方（`PiSession`）之后用 `&mut` 独占消费，因此 `next()` 不需要任何锁。
    /// 第二次调用返回 `None` —— 那意味着有人在重复取同一个流，属编程错误。
    pub fn take_events(&self) -> Option<mpsc::Receiver<Value>> {
        self.events
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .take()
    }

    /// 发一条命令并等它的响应。
    ///
    /// 超时后会把 id 从 pending 表移除 —— 否则迟到的响应会二次 settle
    ///（`oneshot::Sender` 已 drop，`send` 静默失败，但表项会一直堆积）。
    pub async fn request(
        &self,
        mut cmd: Value,
        timeout: Option<Duration>,
    ) -> Result<Value, AppError> {
        let id = uuid::Uuid::new_v4().to_string();
        if let Some(obj) = cmd.as_object_mut() {
            obj.insert("id".into(), json!(id));
        }
        let line = format!("{cmd}\n");

        let (tx, rx) = oneshot::channel();
        self.pending.lock().await.insert(id.clone(), tx);

        {
            use tokio::io::AsyncWriteExt;
            let mut stdin = self.stdin.lock().await;
            stdin
                .write_all(line.as_bytes())
                .await
                .map_err(|e| AppError::Io(format!("pi rpc write: {e}")))?;
            stdin
                .flush()
                .await
                .map_err(|e| AppError::Io(format!("pi rpc flush: {e}")))?;
        }

        // 读循环若**已经**结束（进程比我们写得还快），`pending.clear()` 早已跑过，
        // 刚注册的 sender 没人会 drop —— 不能等超时，得立刻失败。
        if self.ended.load(std::sync::atomic::Ordering::Relaxed) {
            self.pending.lock().await.remove(&id);
            return Err(AppError::Agent(PROCESS_ENDED.into()));
        }

        let wait = async move { rx.await.map_err(|_| AppError::Agent(PROCESS_ENDED.into())) };

        let timeout = timeout.unwrap_or(AUX_TIMEOUT);
        match tokio::time::timeout(timeout, wait).await {
            Ok(Ok(resp)) => Self::unwrap_response(resp),
            Ok(Err(e)) => Err(e),
            Err(_) => {
                self.pending.lock().await.remove(&id);
                Err(AppError::Agent(format!(
                    "pi rpc command timed out after {timeout:?}"
                )))
            }
        }
    }

    /// 发一条命令但**不等响应**（`prompt` 用：完成由 `agent_settled` 决定）。
    ///
    /// `id` 只在**缺省时**补 —— `extension_ui_response` 必须回携带 pi 自己发的
    /// 请求 id（`extension_ui_request.id`），那个值由协议规定，不是我们的 uuid。
    /// 无条件覆盖会让 pi 收到一个它不认识 id 的响应，审批永远无法完成
    ///（工具卡在等回答上，表现为「点了允许没反应」）。
    pub async fn send(&self, mut cmd: Value) -> Result<(), AppError> {
        if let Some(obj) = cmd.as_object_mut() {
            obj.entry("id")
                .or_insert_with(|| json!(uuid::Uuid::new_v4().to_string()));
        }
        use tokio::io::AsyncWriteExt;
        let mut stdin = self.stdin.lock().await;
        stdin
            .write_all(format!("{cmd}\n").as_bytes())
            .await
            .map_err(|e| AppError::Io(format!("pi rpc write: {e}")))?;
        stdin
            .flush()
            .await
            .map_err(|e| AppError::Io(format!("pi rpc flush: {e}")))
    }

    /// pi 把失败放在 `success: false` + `error` 里，不是 JSON-RPC error。
    fn unwrap_response(resp: Value) -> Result<Value, AppError> {
        let ok = resp
            .get("success")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        if ok {
            return Ok(resp.get("data").cloned().unwrap_or(Value::Null));
        }
        let err = resp
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("unknown error");
        Err(AppError::Agent(format!("pi rpc command failed: {err}")))
    }

    /// 终止进程（幂等，不阻塞）。
    pub fn dispose(&self) {
        if self.killed.swap(true, std::sync::atomic::Ordering::Relaxed) {
            return;
        }
        // kill 返回 future，必须 poll 才生效；丢到后台驱动，dispose 立刻返回。
        //
        // 但 kill **句柄本身是同步调用的**（`(self.kill_fn)()`）—— 「已请求终止」这件事
        // 在返回时就可观测，所以契约类测试不需要 sleep 去赌调度。
        let fut = (self.kill_fn)();
        match tokio::runtime::Handle::try_current() {
            Ok(handle) => {
                handle.spawn(async move {
                    let _ = fut.await;
                });
            }
            // 没有 runtime 时 `tokio::spawn` 会 **panic**（比泄漏更糟，且 Drop 里 panic
            // 会 aborts）。此时 kill future 无人驱动 —— 进程由执行层的**退出收敛表**
            // 兜底（长驻 spawn 开 `kill_tree` 即自动登记），至少不是永久孤儿。
            // 必须留痕：不然「这次没杀成」是静默的。
            Err(_) => log::warn!(
                "[pi-rpc] dispose() 在无 tokio runtime 的线程上调用：kill 交给退出收敛表兜底"
            ),
        }
    }
}

/// **所有权契约**：句柄一旦 drop，子进程必须终止。
///
/// # 为什么是 `Drop`，而不是每处 `?` 前面记得调 `dispose()`
///
/// `spawn` 到「会话接管」之间有多条提前返回路径：握手失败、绑定校验失败、以及将来
/// 新增的任何校验。靠调用点自觉清理 = 要求每个作者记住每一个 `?`；`Drop` 把
/// 「**进程生命周期 ⊆ 句柄生命周期**」变成类型级的保证 —— 谁最后持有句柄，谁就负责
/// 带走进程，新增路径自动继承。
///
/// # 实测背景（2026-10-30）
///
/// `agent_chat_resume` 对不存在的会话 spawn 出的 pi 进程，在握手失败后无人回收：
/// `PiSession::start_with` 按值拿走 `proc` 后 `?` 早退，`proc` 被 drop，而当时没有
/// `Drop` 实现 ⇒ 子进程活到应用退出（退出收敛表兜底）。每失败一次漏一个。
impl Drop for PiRpcProcess {
    fn drop(&mut self) {
        self.dispose();
    }
}

/// 测试用 kill 探针：kill 句柄被调用即计数。
///
/// 为什么放在**生产代码区**而不是 `mod tests` 里：进程生命周期契约在进程层，
/// 消费点却分布在会话层（握手失败的早退）与适配器层，探针必须能被它们共用。
/// 判据是「kill 句柄被调用」而不是「进程死没死」—— 进程内假连接没有真 pid，
/// 而 `dispose()` 是**同步**调用句柄的，所以计数同步可见，用例不必 sleep 赌调度。
#[cfg(test)]
pub(crate) struct KillProbe(Arc<std::sync::atomic::AtomicUsize>);

#[cfg(test)]
impl KillProbe {
    pub(crate) fn new() -> Self {
        Self(Arc::new(std::sync::atomic::AtomicUsize::new(0)))
    }

    /// 注入给 [`PiRpcProcess::from_split_with_hooks`] 的 kill 句柄。
    pub(crate) fn kill_fn(&self) -> crate::common::executor::KillFn {
        let counter = Arc::clone(&self.0);
        std::sync::Arc::new(move || {
            counter.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            Box::pin(async { Ok(()) }) as crate::common::executor::KillFuture
        })
    }

    /// 累计被调用的次数。
    pub(crate) fn count(&self) -> usize {
        self.0.load(std::sync::atomic::Ordering::Relaxed)
    }
}
