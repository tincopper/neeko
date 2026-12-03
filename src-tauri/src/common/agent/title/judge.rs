//! 两个正交判据：准入问「配不配」，覆盖序问「谁压谁」。
//!
//! 本文件**只做分派**，任何来源的具体策略都在 `prompt.rs` / `native.rs`：新增来源是加一条
//! `match` 臂 + 一个文件，不会把三个来源的判据混在一处。

use super::TitleSource;

use super::clean::clean;
use super::native::native_candidate;
use super::prompt::prompt_candidate;
use super::text::{
    budgeted, non_empty, truncate, TITLE_CLEAN_BUDGET_CHARS, TITLE_SCAN_BUDGET_CHARS,
};
use super::MAX_TITLE_CHARS;

/// 新来源是否允许覆盖当前来源（同级允许，弱级拒绝）。
///
/// 同级允许覆盖：同一来源后到的那份可能更完整（例如 CLI 重绘出的任务标题比上一帧长）。
/// 反向永不发生：`User` 一旦设置，任何自动来源都不得改写它。
#[must_use]
pub fn should_upgrade(current: TitleSource, incoming: TitleSource) -> bool {
    incoming >= current
}

/// 换会话（CLI 内 `new` / `/new`）之后，当前标题是否**跨会话存活**。
///
/// 同一 PTY 里换一条 CLI 会话时，行的身份不变、会话的内容全换：旧会话的主题不得继续冒充
/// 新会话。唯一例外是 [`TitleSource::User`] —— 用户亲手写的名字属于**这一行**（那个终端），
/// 不属于某一条 CLI 会话，因此换会话不改它。其余来源都是某一条会话的投影（CLI 自述 / 首条
/// 意图 / 占位），随旧会话一起作废。
///
/// 这条判据与 [`should_upgrade`] 同向：自动来源永不胜过 `User`，换会话也不该成为例外。
/// 写成函数而不是调用点的 `if`，是因为「清标题」是一处危险写入 —— 判据必须可直测、可变异。
#[must_use]
pub const fn survives_conversation_switch(source: TitleSource) -> bool {
    matches!(source, TitleSource::User)
}

/// 这一行**学会自己是哪个 agent**之后（`agent_id: None → Some`），当前标题是否仍然作数。
///
/// 与 [`survives_conversation_switch`] 是两条**不同**的判据，别合并：那条问「换了一条 CLI 会话」，
/// 这条问「同一个终端从纯 shell 变成了 agent 终端」。差别就在 `Prompt` 一档：
///
/// | 来源 | 换会话后 | 身份升级后 | 为什么 |
/// | --- | --- | --- | --- |
/// | `User` | 留 | 留 | 用户亲手写的名字属于**这一行** |
/// | `Native` | 丢（旧会话的） | 留 | 它本来就是 CLI 自述的名字 |
/// | `Prompt` | 丢（旧会话的） | **丢** | 纯 shell 行上的 `Prompt` 是**命令文本**（`ls` / `npm test`），升级后它不再是这一行的主题 |
/// | `Placeholder` | 丢 | 丢 | 占位不是标题 |
///
/// `Prompt` 那一格是本函数的**唯一理由**：不清掉它，行会变成「Claude 图标 + 标题 `npm test`」——
/// 用户看到的是上一次 shell 命令冒充 agent 会话。
///
/// 代价（与 PRD 取舍 1 同向）：清掉之后该行要等 agent 自己的标题才会重新进侧栏。
#[must_use]
pub const fn survives_agent_promotion(source: TitleSource) -> bool {
    matches!(source, TitleSource::User | TitleSource::Native)
}

/// 一条候选是否配当标题；配则返回清理后的文本。
///
/// 这是标题系统的**唯一准入判据**：调用点只送「来源 + 原文 + 该会话的 agent」，
/// 不判断文本形状。返回 `None` 表示这条候选不携带会话主题信息 —— 注册表应当
/// **什么都不做**（不是写入空串），让已有标题粘住。
///
/// 各来源的判据见下表；`Native` 的子判据见 `native::native_candidate`。
///
/// | 来源 | 判据 |
/// | --- | --- |
/// | `Placeholder` | 永远 `None`：占位不是标题，由视图解释 |
/// | `User` | 非空白即可（用户说了算，不套任何清理） |
/// | `Prompt` | 含字母/数字、非斜杠命令、剥掉客套包装后仍非空 |
/// | `Native` | 剥装饰后非空、≥ 2 字符、含字母数字、非身份回显 / 状态词 / `Terminal N` / cwd |
///
/// # 两段预算（都在净化/判决**之前**，分配上界与判据口径分开）
///
/// 标题是预览：一条 200KB 的粘贴 prompt 不该在事件泵线程上被 `clean` 拷成几份。所以
/// - 净化只看 `TITLE_CLEAN_BUDGET_CHARS` 窗口（宽到能跨过一个真实隐藏块）；
/// - 判据只看 `TITLE_SCAN_BUDGET_CHARS` 前缀（净化只会变短，此后无需再截）。
#[must_use]
pub fn admit(source: TitleSource, raw: &str, agent_id: Option<&str>) -> Option<String> {
    // `User` 是用户亲手写的名字：不套任何清理（含净化）。
    if matches!(source, TitleSource::User) {
        return non_empty(truncate(
            budgeted(raw, TITLE_SCAN_BUDGET_CHARS),
            MAX_TITLE_CHARS,
        ));
    }
    // 其余来源都先过**同一份净化**（隐藏块 / 图片引用 / harness 套话 / markdown 标记），
    // 再交给来源策略判决。净化与判决分两步：前者只删非语义文本，后者只回答配不配。
    let cleaned = clean(budgeted(raw, TITLE_CLEAN_BUDGET_CHARS));
    let text = budgeted(&cleaned, TITLE_SCAN_BUDGET_CHARS);
    match source {
        TitleSource::Placeholder => None,
        TitleSource::Prompt => prompt_candidate(text),
        TitleSource::Native => native_candidate(text, agent_id),
        TitleSource::User => unreachable!("User handled above"),
    }
}
