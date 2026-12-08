//! SSH 连接池：按「连接身份」复用 TCP + 认证，channel 级并发。
//!
//! # 为什么需要它
//!
//! 旧实现每条命令都 `connect_and_authenticate`：一次 TCP 建连 + 密钥交换 + 认证。
//! 打开一个远程项目要跑 12 条 git 命令（`is_git_repo` / `rev-parse` / `branch` /
//! `worktree list` / `status` / `rev-list` …）⇒ **12 次完整握手**。远端每次都新开一个
//! sshd 会话，实测 logind session 累积到 64 个，逼近 `MaxSessions` / `MaxStartups`
//! 后整台机器拒绝新连接（`kex_exchange_identification: Connection closed`）。
//!
//! # 池化的是什么
//!
//! **只有连接**（`russh::client::Handle`）。一次连接可以并发开多个 channel，
//! 每条命令仍是自己的 channel —— 隔离性不变，省掉的只是握手。
//!
//! 身份 = `(host, port, username, auth)`。`auth` 参与身份是必须的：换一份凭据就是
//! 另一个身份，复用会让「改了密码却连上旧会话」变成静默错误。
//!
//! # 失效与回收
//!
//! - **失效判据只有一个**：`Handle::is_closed()`。拿到的连接若已关闭，立即丢弃并重连一次
//!   （重连只试一次 —— 连续失败说明是认证 / 网络问题，不是池的问题，必须把真实错误抛出去）。
//! - **空闲回收**：条目记录 `last_used`；`sweep_idle` 关闭超过 `IDLE_TIMEOUT` 未使用的连接。
//!   不做「定时任务」—— 回收挂在取用路径上（`acquire` 顺带清理），这样没有后台线程、
//!   没有需要关停的运行时，测试也不需要等待定时器。
//! - **显式断开**：命令结束**不**断连接（这正是池的意义）；连接由空闲回收或进程退出收尾。
//!
//! # 为什么用 `Mutex<HashMap>` 而不是无锁结构
//!
//! 临界区只做「查表 / 插入 / 摘除」，不含 await（连接建立与命令执行都在锁外）。
//! 锁中毒视为不可恢复（与仓库既有约定一致：`lock_warn` 语义），不做静默降级 ——
//! 降级成「每次都新建连接」会让本模块的存在意义消失且症状极难察觉。

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use russh::client::Handle;

use crate::common::connection::types::AuthMethod;
use crate::common::executor::ssh_auth::{self, Client};

/// 空闲多久后关闭连接。
///
/// 取值权衡：太短则「打开项目 → 切走 → 切回」又要重新握手；太长则远端会话常驻。
/// 5 分钟覆盖「读代码时偶尔触发 git 操作」的间隔，又不会让闲置连接挂一整天。
pub const IDLE_TIMEOUT: Duration = Duration::from_secs(300);

/// 连接身份：换了其中任何一项都是另一条连接。
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct ConnectionKey {
    /// Remote host.
    pub host: String,
    /// SSH port.
    pub port: u16,
    /// Remote username.
    pub username: String,
    /// Credentials. 参与身份 —— 换凭据就是另一个身份。
    pub auth: AuthMethod,
}

impl ConnectionKey {
    /// Builds a key from the executor's fields.
    #[must_use]
    pub fn new(host: &str, port: u16, username: &str, auth: &AuthMethod) -> Self {
        Self {
            host: host.to_string(),
            port,
            username: username.to_string(),
            auth: auth.clone(),
        }
    }
}

/// 池中一条连接。
struct Pooled {
    handle: Arc<Handle<Client>>,
    last_used: Instant,
}

/// 连接池：按 [`ConnectionKey`] 复用已认证的连接。
///
/// 全局单例（[`shared`]）：连接是进程级资源，按 `SshExecutor` 实例分池只会让
/// 「同一台主机的两个 executor」各握一份连接，等于没有池化。
pub struct ConnectionPool {
    entries: Mutex<HashMap<ConnectionKey, Pooled>>,
    idle_timeout: Duration,
}

impl ConnectionPool {
    /// Creates an empty pool with the given idle timeout.
    #[must_use]
    pub fn with_idle_timeout(idle_timeout: Duration) -> Self {
        Self {
            entries: Mutex::new(HashMap::new()),
            idle_timeout,
        }
    }

    /// 取一条**可用**连接：命中且未关闭则复用，否则建立新连接。
    ///
    /// 顺带回收空闲超时的条目（把回收挂在取用路径上，不需要后台任务）。
    pub async fn acquire(
        &self,
        key: &ConnectionKey,
    ) -> Result<Arc<Handle<Client>>, ssh_auth::PoolError> {
        self.sweep_idle();

        // ① 命中且仍活着 ⇒ 复用。锁在 await 之前释放。
        if let Some(handle) = self.live_entry(key) {
            return Ok(handle);
        }

        // ② 未命中 / 已失效 ⇒ 建立新连接（锁外进行：握手可能耗时数秒）。
        let handle = Arc::new(
            ssh_auth::connect_and_authenticate(&key.host, key.port, &key.username, &key.auth)
                .await
                .map_err(ssh_auth::PoolError::from)?,
        );

        // ③ 落池。并发建连时后到者覆盖先到者：两条都可用，留一条即可
        //    （被覆盖的那条 Arc 计数归零后由 Drop 关闭）。
        let mut entries = self.lock();
        entries.insert(
            key.clone(),
            Pooled {
                handle: Arc::clone(&handle),
                last_used: Instant::now(),
            },
        );
        drop(entries);
        Ok(handle)
    }

    /// 记录一次使用（刷新空闲计时）。
    pub fn touch(&self, key: &ConnectionKey) {
        if let Some(entry) = self.lock().get_mut(key) {
            entry.last_used = Instant::now();
        }
    }

    /// 关闭并移除指定连接（测试与显式清理用）。
    pub fn remove(&self, key: &ConnectionKey) {
        let removed = self.lock().remove(key);
        drop(removed);
    }

    /// 关闭并移除**所有**连接。
    pub fn clear(&self) {
        self.lock().clear();
    }

    /// 当前池中条目数（测试与观测用）。
    #[must_use]
    pub fn len(&self) -> usize {
        self.lock().len()
    }

    /// 池是否为空。
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// 关闭空闲超时的连接。
    pub fn sweep_idle(&self) {
        let now = Instant::now();
        let timeout = self.idle_timeout;
        let mut entries = self.lock();
        entries.retain(|_, entry| is_fresh(entry.last_used, now, timeout));
    }

    /// 命中且未关闭的条目（已关闭的顺带摘除）。
    fn live_entry(&self, key: &ConnectionKey) -> Option<Arc<Handle<Client>>> {
        let mut entries = self.lock();
        let entry = entries.get_mut(key)?;
        if entry.handle.is_closed() {
            // 对端已断（网络抖动 / sshd 重启）：摘掉，让调用方重建。
            entries.remove(key);
            return None;
        }
        entry.last_used = Instant::now();
        Some(Arc::clone(&entry.handle))
    }

    /// 取锁：容忍中毒（与 `common::terminal::locks::lock_warn` 同语义）。
    ///
    /// 临界区只有查表 / 插入 / 摘除，不含 await；中毒意味着「某个持锁线程 panic」，
    /// 表本身大概率仍可用。fail-loud 会把一次偶发 panic 放大成「SSH 完全不可用」，
    /// 而静默降级成「每次新建连接」又会掩盖症状 —— 所以记一条 warn 后继续。
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<ConnectionKey, Pooled>> {
        match self.entries.lock() {
            Ok(guard) => guard,
            Err(poisoned) => {
                log::warn!("[ssh-pool] connection pool lock poisoned, continuing with inner");
                poisoned.into_inner()
            }
        }
    }
}

/// 进程级共享池。
///
/// 连接是**进程级**资源：按 executor 实例分池会让同一主机存在多份连接，
/// 等于没有池化（每份各自握手一次）。
static SHARED: std::sync::LazyLock<ConnectionPool> =
    std::sync::LazyLock::new(|| ConnectionPool::with_idle_timeout(IDLE_TIMEOUT));

/// 取进程级共享池。
#[must_use]
pub fn shared() -> &'static ConnectionPool {
    &SHARED
}

/// 回收判据（纯函数）：条目是否仍在使用窗口内。
///
/// 抽出来是为了可测 —— `Pooled` 持有 `Handle`，没有公开的无连接构造器，
/// 直接对条目做断言会逼测试去建真实连接。
#[must_use]
fn is_fresh(last_used: Instant, now: Instant, idle_timeout: Duration) -> bool {
    now.duration_since(last_used) < idle_timeout
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(host: &str) -> ConnectionKey {
        ConnectionKey::new(host, 22, "u", &AuthMethod::KeyFile("/k".into()))
    }

    /// 凭据是身份的一部分：换一份凭据就是另一条连接。
    ///
    /// 若 `auth` 不参与身份，改密码后仍会命中旧连接 —— 用户以为新凭据生效了，
    /// 实际用的是上一次会话，这类错误没有任何报错可循。
    #[test]
    fn credentials_are_part_of_the_identity() {
        let a = ConnectionKey::new("h", 22, "u", &AuthMethod::Password("a".into()));
        let b = ConnectionKey::new("h", 22, "u", &AuthMethod::Password("b".into()));
        assert_ne!(a, b, "不同凭据必须是不同连接");

        let c = ConnectionKey::new("h", 22, "u", &AuthMethod::Password("a".into()));
        assert_eq!(a, c, "同身份必须可复用");
    }

    /// 端口 / 用户名同样是身份的一部分（同主机多账号是常见部署）。
    #[test]
    fn host_port_and_user_all_matter() {
        let base = ConnectionKey::new("h", 22, "u", &AuthMethod::Password("p".into()));
        assert_ne!(
            base,
            ConnectionKey::new("h2", 22, "u", &AuthMethod::Password("p".into()))
        );
        assert_ne!(
            base,
            ConnectionKey::new("h", 2222, "u", &AuthMethod::Password("p".into()))
        );
        assert_ne!(
            base,
            ConnectionKey::new("h", 22, "v", &AuthMethod::Password("p".into()))
        );
    }

    /// 回收判据：恰好等于阈值的算超时（`<` 而非 `<=`）。
    #[test]
    fn freshness_is_strictly_less_than_the_timeout() {
        let now = Instant::now();
        let timeout = Duration::from_secs(300);

        assert!(is_fresh(now, now, timeout), "刚用过必须是新鲜的");
        assert!(
            is_fresh(now - Duration::from_secs(299), now, timeout),
            "未到阈值仍是新鲜的"
        );
        assert!(
            !is_fresh(now - Duration::from_secs(300), now, timeout),
            "恰好到阈值即视为空闲超时"
        );
        assert!(
            !is_fresh(now - Duration::from_secs(301), now, timeout),
            "超过阈值必须回收"
        );
    }

    /// 空池的观测面（避免 `len` / `is_empty` 在无连接时误报）。
    #[test]
    fn a_fresh_pool_is_empty() {
        let pool = ConnectionPool::with_idle_timeout(IDLE_TIMEOUT);
        assert!(pool.is_empty());
        assert_eq!(pool.len(), 0);
        // 显式清理幂等：空池上 clear / remove 不得 panic。
        pool.clear();
        pool.remove(&key("absent"));
        assert!(pool.is_empty());
    }
}
