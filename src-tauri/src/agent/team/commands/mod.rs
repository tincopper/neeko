//! 团队域的 `#[tauri::command]`（**极薄**，红线 6）。
//!
//! 十六条命令：
//!
//! | 命令 | 方向 | 载荷 |
//! | --- | --- | --- |
//! | `start_team_session` | 写 | 建队 + 起队长 PTY（`create_team` 的唯一生产调用方；带团队配置）|
//! | `team_list` | 读 | **这台机器上**的团队清单（重启后重开自己的队靠它；有界 + `truncated`）|
//! | `team_snapshot` | 读 | 团队行 + 花名册 + 任务板列（**无 `body`**，红线 4）|
//! | `team_task_detail` | 读 | 列视图 + 派活正文（点开才拉）|
//! | `team_task_events` | 读 | 一个任务的步骤轨迹，按 `id` 游标向前翻页 |
//! | `team_task_retry` | 写 | 失败 / 冻结的任务重试回 `pending`（人工重试 = 新预算；可改派；`done` 拒绝）|
//! | `team_member_detail` | 读 | 成员行 + 它的任务 + 待批队列 + 最近 50 条事件（点开才拉）|
//! | `team_launchable_agents` | 读 | **这台机器上**每个可选 agent 一条 `{ agentId, refusal }`（面板置灰依据）|
//! | `team_options` | 读 | **这个队**允许谁 / 还能加几个 / 缺省值（建队前 `team_id = None` → 全部可启动）|
//! | `team_close` | 写 | 关进程 → 归档成员 → 作废凭证（失败停在 `closing`，可重试）|
//! | `team_resume` | 写 | 用成员**自己的原生会话 id**重建进程（`team_id` + 可选 `member_id`）|
//! | `team_delete` | 写 | **永久删除**一个 `closed` 的队（`active` / `closing` 一律拒，返回 `()`）|
//! | `team_rename` | 写 | 改**显示名**（任何状态都允许：名字不参与任何判据，返回 `()`）|
//! | `team_role_list` | 读 | 角色库预设清单 |
//! | `team_role_save` | 写 | 保存角色预设（同名校 = 编辑） |
//! | `team_role_delete` | 写 | 删除角色预设 |
//!
//! 十六条都只做「接收参数 → 校验 → 调度」：视图构造在 [`crate::agent::team::view`]，可选项面在
//! [`crate::agent::team::options`]，建队/起进程在 `bootstrap` + `execution`，准入判定在
//! [`crate::agent::team::admission`]，删除与重试的状态判据在 [`crate::agent::team::manager`]，
//! 恢复的语义在 [`crate::agent::team::resume`]（红线 6：命令里不留一条恢复规则）。
//!
//! # 两条写命令的不可逆程度不同
//!
//! `team_close` 是可**重试**的（有成员关不掉时整次 `Err`，团队停在 `closing`，再调一次就是
//! 同一目标集重走一遍）；`team_delete` 是**永久**的（行 + 成员 + 任务 + 审计一起没，
//! `team_list` 再也看不到它）。所以后者不是前者的一个布尔参数：那会让一次「重试关闭」的
//! 调用多带一个能毁数据的开关，而它长得和关闭一模一样。
//! # 两条读命令**不做 principal 校验**（不是漏了）
//!
//! 它们是**本地 Tauri 入口**，不是 MCP 工具：调用方是本机用户点开自己机器上的面板。授权矩阵
//! [`crate::agent::team::authorize`] 回答的是「**成员**（模型进程）能不能对**队友**做某件事」——
//! 那是把不可信主体放进同一个写面之后的约束。本机用户不在这条判定里：他能直接写 `~/.neeko`，
//! 用面板比绕过面板去改库还费劲。MCP 工具面（`dispatch`）仍然逐工具授权，那条路一行没动。
//!
//! 判据 `the_local_entry_does_not_depend_on_the_mcp_vocabulary` 把这条分界钉在**源码**上：
//! 本目录的生产文件不出现 MCP 的模块路径，也不出现工具回复的类型名（副作用走
//! `execution::Effect`，结果走 `execution::EffectOutcome`）。
//!
//! # 读＝阻塞 I/O ⇒ 阻塞池（红线 3）
//!
//! 花名册走 `TeamStore::list_members`（rusqlite 同步 API），成员详情的事件流走
//! `TeamStore::member_events`（同一类阻塞读）。三条读命令都通过
//! [`crate::common::runtime::run_blocking_result`] 进阻塞池：本域**不自己** spawn（同
//! `TeamManager` 的取舍），命令层是唯一知道自己在哪个 runtime 上的地方。
//!
//! # 为什么不叫「提升为队长」
//!
//! 提升在技术上不成立：CLI 的 MCP 配置是启动期读取的，已在跑的进程塞不进新的 MCP server。
//! 所以入口是**新开一个会话**（`bootstrap` 的模块文档详细记了这条裁决）。用户看到的差别
//! 只是「队长会话」是新开的那一个。
//!
//! # 顺序即契约（`start_team_session`）
//!
//! ```text
//! 端点门面        → 没有它，队长起来了也连不上工具面 ⇒ 先拒（此时库里什么也没有）
//! 项目环境         → 未知 project_id 直接拒：环境归属是项目的事实，不是从路径猜的
//!                    （v16；与端点同一台阶——两件都是「有没有能力做这件事」）
//! 工作区地址       → `(project_id, workspace_worktree)` → 已校验的 WorkspaceRef（v23）：
//!                    未注册的工作树在这里拒，团队根必须等于该工作区的根
//! 规范化项目路径   → 信任根（红线 8），I/O ⇒ 阻塞池
//! plan_team        → 纯函数：准入 + 空 project_id + 两行装配（拒绝都发生在写库之前）
//! create_team_with_lead → 一次写入，不留「没有队长的团队」
//! start_member     → **与成员完全同一条**执行路径（签发凭证 → 起 PTY → 回填句柄）
//! ```
//!
//! # 残余失败面（已记账，C11）
//!
//! `create_team_with_lead` 成功而 `start_member` 失败时，库里会留下「有队长行、无进程」的
//! 团队。那是两相位设计**刻意接受**的可查询状态（同 `team_spawn` 的失败语义），缺的是
//! 一条「重试起进程」的入口 —— 那是下一步，不在本命令里偷偷做回滚（回滚会删掉用户刚
//! 建的队，而失败原因可能只是 CLI 二进制没装）。
//!
//! # 模块边界（红线 9：本文件只做 `mod` 声明与 `pub use`）
//!
//! 按**各自拥有的数据**拆成同级子模块：
//!
//! | 子模块 | 拥有的数据 | 命令 |
//! | --- | --- | --- |
//! | [`lifecycle`] | 团队生命周期 | `start_team_session` · `team_close` · `team_resume` · `team_delete` · `team_rename` |
//! | [`members`] | 成员与角色库 | `team_launchable_agents` · `team_member_detail` · `team_role_list` · `team_role_save` · `team_role_delete` |
//! | [`tasks`] | 任务板 | `team_task_detail` · `team_task_events` · `team_task_retry` |
//! | [`observe`] | 团队只读面 | `team_list` · `team_options` · `team_snapshot` |
//! | `ids` | 入参校验 | `require_id`（`pub(super)`，不导出到域外） |
//!
//! `pub use *` 把子模块命令（含宏生成的 `__cmd__*`）拍平到本模块，路径
//! `crate::agent::team::commands::<name>` 因此仍解析到同一份实现。

mod ids;
mod lifecycle;
mod members;
mod observe;
mod tasks;

#[cfg(test)]
mod tests;

pub use lifecycle::*;
pub use members::*;
pub use observe::*;
pub use tasks::*;
