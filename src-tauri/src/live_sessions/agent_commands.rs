//! 「这一行启动的是哪个 agent」的**端口**（依赖倒置）。
//!
//! 判据本身属于 **agent 域**：它才认识 `AgentConfig.command` 那张表（内置 + 用户自定义）。
//! 把它搬进本域会造出第二份命令表（红线 17 的同源问题），而把注册表搬进 agent 域又会让
//! 「身份升不升」的裁决离开它唯一的写者。所以这里只留一个方法。
//!
//! 生产实现是**组合根适配** `crate::app::AgentManagerResolver` —— 接线归组合根，
//! 两侧域都不认识对方的内部结构（与 `app::RegistryMemberSessions` 同一条理由）。
//!
//! # 调用顺序是契约
//!
//! 生产实现内部会取自己的锁（持 `AgentManager`）。调用方必须在取**注册表**锁之前调用它 ——
//! 绝不在 `Registry` 的 `mutate` 闭包里调用：那会把两把锁嵌套起来，而嵌套顺序由调用点决定
//! （给未来留一个死锁形状）。

/// 一行命令 → 它启动的 agent id（`None` = 不是任何已注册 agent 的启动命令）。
///
/// 判据必须是**字面量**（首个可执行 token 的 basename）：不做 shell 解析、不展开别名。
/// 「认不出」必须保持为 `None`，那正是今天的行为（这一行仍是纯 shell）。
pub trait AgentCommandResolver: Send + Sync {
    /// 这一行启动的是哪个 agent。
    fn resolve(&self, line: &str) -> Option<String>;
}

/// 未注入时的默认实现：永远认不出（识别不发生）。
///
/// 注册表的默认值必须是它，而不是「生产实现 + 一个开关」：未接线的单测与无 GUI 场景
/// 因此**零行为变化**，而接线只在组合根发生一次。
pub struct NoopAgentCommandResolver;

impl AgentCommandResolver for NoopAgentCommandResolver {
    fn resolve(&self, _line: &str) -> Option<String> {
        None
    }
}
