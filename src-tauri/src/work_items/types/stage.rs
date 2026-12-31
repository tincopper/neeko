//! 阶段轨：默认阶段表与轨派生。

use serde::{Deserialize, Serialize};

use super::transition::{StageDriver, StageTransition};

/// 默认阶段轨（design §11.5）。顺序即流转方向，首项是新建工作项的缺省阶段。
pub const DEFAULT_STAGES: [&str; 5] = ["Backlog", "Ready", "In Progress", "Review", "Done"];

/// 本地工作项的阶段轨（design §3.2.1 的 `progress`）。
///
/// **不叫 `workflow`**：执行侧的 `flow` 是「预先编排的静态图」，两者撞名会让
/// 「工作项在哪个阶段」与「流程跑到第几步」变成同一个词（design §2.1）。
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StagePlan {
    /// 阶段顺序（索引即位置，首项是新建工作项的缺省阶段）。
    pub stages: Vec<String>,
    /// 可执行流转。缺省只连**相邻**两两且双向：跨阶段直达会让「经过 Review」变成
    /// 一句没人执行的承诺（design §11.5 的灰色圆）。
    pub transitions: Vec<StageTransition>,
    /// **闸门阶段**：离开它必须人工确认，自动事件不得穿过（design §13）。
    ///
    /// 单独一列而不是塞进 `stages` 的对象化形状：阶段序被看板列 / 表单下拉 / Stage Rail
    /// 三处按字符串消费，改成对象会让这三处同时改形状，而收益只是少一个数组。
    pub gates: Vec<String>,
}

impl Default for StagePlan {
    /// 默认轨的驱动表（design §13）：
    ///
    /// ```text
    /// Backlog ─manual─▶ Ready ─runStarted─▶ In Progress ─runSettled─▶ Review ─manual─▶ Done
    /// ```
    ///
    /// 只有 `Review` 是闸门：执行结束后自动落到 Review（「跑完了，去看」），而「真的做完了」
    /// 永远是人说的。回退边一律 manual —— 自动把卡片往回推等于替用户否定自己刚才的判断。
    fn default() -> Self {
        let stages: Vec<String> = DEFAULT_STAGES.iter().copied().map(str::to_owned).collect();
        let mut plan = Self::from_stages(stages);
        // 驱动表是**数据**：逐条写出来（而不是按名字推导），自定义轨照这个形状加边即可。
        let drivers = [
            ("Backlog", "Ready", StageDriver::Manual),
            ("Ready", "In Progress", StageDriver::RunStarted),
            ("In Progress", "Review", StageDriver::RunSettled),
            ("Review", "Done", StageDriver::Manual),
        ];
        for (from, to, driver) in drivers {
            if let Some(edge) = plan
                .transitions
                .iter_mut()
                .find(|edge| edge.from == from && edge.to == to)
            {
                edge.driver = driver;
            }
        }
        plan.gates = vec!["Review".to_owned()];
        plan
    }
}

impl StagePlan {
    /// 由阶段顺序派生出「相邻两两、双向」的流转集合。
    ///
    /// 这是本 domain 里**唯一**产生 transitions 的地方：让调用方各自拼边，等于允许
    /// 「跨阶段也合法」和「单向轨」这两种互相矛盾的轨道同时存在。
    #[must_use]
    pub fn from_stages(stages: Vec<String>) -> Self {
        let mut transitions = Vec::with_capacity(stages.len().saturating_mul(2));
        for pair in stages.windows(2) {
            let (from, to) = (pair[0].clone(), pair[1].clone());
            transitions.push(StageTransition {
                from: from.clone(),
                to: to.clone(),
                driver: StageDriver::Manual,
            });
            transitions.push(StageTransition {
                from: to,
                to: from,
                driver: StageDriver::Manual,
            });
        }
        // 自定义轨默认全人工、无闸门：自动流转需要显式声明，不能靠位置猜。
        Self {
            stages,
            transitions,
            gates: Vec::new(),
        }
    }

    /// 离开 `stage` 是否需要人工确认。
    #[must_use]
    pub fn is_gated(&self, stage: &str) -> bool {
        self.gates.iter().any(|gated| gated == stage)
    }

    /// `from → to` 那条边（不是相邻边则为 `None`）。
    #[must_use]
    pub fn edge(&self, from: &str, to: &str) -> Option<&StageTransition> {
        self.transitions
            .iter()
            .find(|edge| edge.from == from && edge.to == to)
    }

    /// 这个 stage 是否属于本轨（`create` 的输入校验用）。
    #[must_use]
    pub fn has_stage(&self, stage: &str) -> bool {
        self.stages.iter().any(|known| known == stage)
    }

    /// 新建工作项的缺省阶段 = 轨首项。
    ///
    /// 空轨退回 [`DEFAULT_STAGES`] 首项而不是报错：空轨是「配置坏了」，把一个可用的
    /// 缺省值换成一次失败，只会让用户连建一条工作项都做不到。
    #[must_use]
    pub fn initial_stage(&self) -> String {
        self.stages
            .first()
            .cloned()
            .unwrap_or_else(|| DEFAULT_STAGES[0].to_owned())
    }

    /// `from → to` 是否允许**直接**流转。
    ///
    /// 同阶段（`from == to`）返回 `false`：它不是一次流转，而是一次空操作 —— 允许它会让
    /// 「拖回原列」写一次 `updated_at`，列表顺序因此无故跳动。
    #[must_use]
    pub fn can_transition(&self, from: &str, to: &str) -> bool {
        self.transitions
            .iter()
            .any(|edge| edge.from == from && edge.to == to)
    }

    /// `stage` 的**直接可达**目标（按阶段顺序）。
    ///
    /// 未知 stage 返回空集合：调用方（`transition` 的拒绝消息）把它如实渲染成「没有合法
    /// 目标」，比在错误路径上再抛一次错更容易定位 —— 拒绝消息本身已经带着当前 stage。
    #[must_use]
    pub fn neighbors(&self, stage: &str) -> Vec<String> {
        self.transitions
            .iter()
            .filter(|edge| edge.from == stage)
            .map(|edge| edge.to.clone())
            .collect()
    }
}
