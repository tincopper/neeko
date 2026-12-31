//! 工作项实体、优先级与写入口的输入。

use anyhow::{bail, Result};
use serde::{Deserialize, Serialize};

/// 优先级（design §3.1 的 `priority.rank` 在 Local Provider 里的最小形态）。
///
/// 库里存 `p0` / `p1` / `p2` / `p3`（人可读，`sqlite3` 能直接查），`NULL` = 未设。
/// 完整形态（`{ rank, label }`）要等第三方 provider 的状态机映射一起落地 —— 那时
/// `label` 是**平台原文**（"Urgent" / "P0 - Blocker"），不该由 Local 的枚举替它决定。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Priority {
    /// 最高（阻塞他人）。
    P0,
    /// 高。
    P1,
    /// 中（缺省档位的常见值）。
    P2,
    /// 低。
    P3,
}

impl Priority {
    /// 落库 / 上线文本（唯一来源）。
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::P0 => "p0",
            Self::P1 => "p1",
            Self::P2 => "p2",
            Self::P3 => "p3",
        }
    }
}

impl TryFrom<&str> for Priority {
    type Error = anyhow::Error;

    fn try_from(text: &str) -> Result<Self, Self::Error> {
        match text {
            "p0" => Ok(Self::P0),
            "p1" => Ok(Self::P1),
            "p2" => Ok(Self::P2),
            "p3" => Ok(Self::P3),
            other => bail!("unknown priority `{other}`, expected one of p0 | p1 | p2 | p3"),
        }
    }
}

/// 一条本地工作项（`work_item` 行）。
///
/// `stage` 是**自由文本**而不是枚举：阶段轨是可配置的（design §4.5 的
/// "Configure stages"），把它编译进枚举等于让自定义轨必须先改代码。
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkItem {
    /// 工作项 id，形如 `wi_<uuid v4>`。
    pub id: String,
    /// 归属项目 id（列表的唯一筛选维度：Tasks 是**项目级** inbox）。
    pub project_id: String,
    /// 标题（非空，已 trim）。
    pub title: String,
    /// 正文（markdown，可以为空；不 trim —— 正文的首行缩进有意义）。
    pub body: String,
    /// 当前 stage（属于 [`StagePlan::stages`]）。
    pub stage: String,
    /// 优先级；`None` = 未设。
    pub priority: Option<Priority>,
    /// 标签（已去空白、去空串、保序去重）。
    pub labels: Vec<String>,
    /// 负责人；`None` = 未分配。
    pub assignee: Option<String>,
    /// 创建时间（epoch 毫秒）。
    pub created_at: i64,
    /// 最后修改时间（epoch 毫秒）：`create` 时等于 `created_at`，任何写路径都必须推进它
    /// —— 列表按它倒序，不推进的表现是「刚改过的卡片沉在列表底部」。
    pub updated_at: i64,
}

// ═══════════════════════════════════════════════════════════════════
// 写入口的输入
// ═══════════════════════════════════════════════════════════════════
//
// 这几个结构体是**域内**输入（命令层装配 → manager 校验），不跨 IPC：线上键是扁平的
// camelCase 参数（`invoke('work_item_create', { projectId, title, … })`），把它们塞进
// params 结构体会多一层嵌套（`{ params: { … } }`），与全仓 100+ 命令的口径不一致。
// 校验（空标题、未知 stage / priority、标签规范化）一律在 manager —— 那是唯一能同时
// 服务 UI 与未来 provider 写回路径的地方。

/// `create` 的输入。可空字段的 `None` = 缺省值（`body=""`、`labels=[]`、`stage=轨首项`）。
#[derive(Clone, Debug)]
pub struct CreateWorkItem {
    /// 归属项目 id（空串被拒）。
    pub project_id: String,
    /// 标题（trim 后为空被拒）。
    pub title: String,
    /// 正文；`None` = 空正文。
    pub body: Option<String>,
    /// 初始 stage；`None` = 轨首项。
    pub stage: Option<String>,
    /// 优先级文本（`p0`..`p3`）；`None` / 空串 = 未设。
    pub priority: Option<String>,
    /// 标签；`None` = 空集合。
    pub labels: Option<Vec<String>>,
    /// 负责人；`None` / 空串 = 未分配。
    pub assignee: Option<String>,
}

/// `update` 的输入（**没有 `stage` 字段**）。
///
/// # 可空字段的清除语义：空串 = 清空
///
/// Tauri 的扁平参数解码无法区分「没传」与「传了 `null`」（两者都落成 `Option::None`），
/// 所以「清空一个可空字段」在线上只能用**空串**表达。这不是偷懒：把一个清不掉的字段
/// 伪装成可编辑字段，才是真的缺陷（用户清掉负责人 → 保存 → 负责人还在）。
/// 清单：`priority = ""` → 未设；`assignee = ""` → 未分配；`labels = []` → 空集合；
/// `title = ""` → 被拒（标题是必填）；`body = ""` → 清空正文（合法）。
#[derive(Clone, Debug)]
pub struct UpdateWorkItem {
    /// 要改的工作项 id。
    pub id: String,
    /// 新标题；`None` = 不改。
    pub title: Option<String>,
    /// 新正文；`None` = 不改。
    pub body: Option<String>,
    /// 新优先级文本；`None` = 不改，`Some("")` = 清空。
    pub priority: Option<String>,
    /// 新标签（整批替换）；`None` = 不改。
    pub labels: Option<Vec<String>>,
    /// 新负责人；`None` = 不改，`Some("")` = 清空。
    pub assignee: Option<String>,
}
