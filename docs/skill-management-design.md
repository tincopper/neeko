# Skill 系统设计（概览）

> 本文只留**职责划分与落点**；代码是唯一事实源，勿在此抄数据模型副本。
> 实现：`src-tauri/src/library/skill/`（后端）、`src/features/skill/`（前端）。
> 术语：见 [`CONTEXT.md`](../CONTEXT.md)「Skill / Tag Group」。
> 项目级同步与 Project Tag Group 契约：`.trellis/spec/backend/project-skill-sync.md`。

---

## 1. 能力边界

Skill 是**可复用的能力目录**（含 `SKILL.md` 清单），与具体 Agent 无关。系统负责：安装、集中托管、
同步到各 Agent 的工具目录、按 Tag Group 启停、检查远端更新、卸载。

## 2. 来源（`source_type`）

| 来源 | 说明 |
| --- | --- |
| `local` | 本地目录 |
| `git` | git 仓库（branch / tag / subpath） |
| `skillssh` | skills.sh 市场 |

## 3. 后端模块分工（`library/skill/`）

| 模块 | 职责 |
| --- | --- |
| `central_repo.rs` | 中央仓库路径（`~/.neeko/skills/`） |
| `installer.rs` | 从本地 / git / 归档安装（git 预览与缓存） |
| `git_fetcher.rs` | 克隆与 URL 解析 |
| `content_hash.rs` | 内容寻址哈希（更新判定） |
| `skill_metadata.rs` | `SKILL.md` frontmatter 解析 |
| `sync_engine.rs` | 部署到工具目录（symlink / copy，按目标配置） |
| `scanner.rs` | 扫描工具目录里未托管的 Skill |
| `skillssh_api.rs` | 市场客户端 |
| `commands.rs` / `types.rs` | Tauri 命令与 DTO |

数据落在 `neeko.db`（表与迁移见 `library/` 的 migrations 与 `model.rs`）。
状态机与启停/回滚的判据见 `commands.rs` 与 `sync_engine.rs` 内注释与测试。

## 4. 前端分工（`src/features/skill/`）

- `api/skillApi.ts` —— 全部 Skill IPC 的入口（其余文件不得直接 `invoke`）。
- `store.ts` —— 列表 / Tag Group / 视图过滤状态。
- `components/` —— 列表、详情、安装/更新对话框、项目级同步界面。
- 展示形态与文案约定：`.trellis/spec/frontend/`（组件 / 交互 / 设计 token 三份指南）。

## 5. 与项目的关系

- **Tag Group**：按角色聚合 Skill；组内 Skill 继承启停；可全局或绑定具体项目。
- **Project 级同步**：项目内 `project tag group` 与 target Agent 的落盘契约见
  `.trellis/spec/backend/project-skill-sync.md`；跨栈身份（项目 / 工作区 / 路径）遵守红线 12 与
  `docs/domain-model.md`。
