//! Skill 命令层：**只做**参数接收 → 校验 → 取 `State` → 调度 `service` → `map_err`（红线 6）。
//!
//! 按命令族拆成同级模块（红线 9：本文件只做 `mod` 声明与 `pub use`）：
//! 库内技能 CRUD / 文档在 [`skill`]，标签组在 [`tag`]，同步与部署在 [`sync`]，
//! 项目绑定与计数在 [`project`]，项目内技能目录在 [`project_skill`]，
//! Agent 技能目录在 [`agent`]，Git 安装预览在 [`install`]，
//! skills.sh 市场在 [`marketplace`]，Prompt 在 [`prompt`]。
//!
//! `pub use *` 把子模块命令（含宏生成的 `__cmd__*`）拍平到本模块，路径
//! `crate::library::skill::commands::<name>` 因此仍解析到同一份实现。

mod agent;
mod install;
mod marketplace;
mod project;
mod project_skill;
mod prompt;
mod skill;
mod sync;
mod tag;

#[cfg(test)]
mod tests;

pub use super::dto::*;
pub use agent::*;
pub use install::*;
pub use marketplace::*;
pub use project::*;
pub use project_skill::*;
pub use prompt::*;
pub use skill::*;
pub use sync::*;
pub use tag::*;
