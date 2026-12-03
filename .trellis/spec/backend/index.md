# 后端开发指南

> 本项目 Rust/Tauri 后端开发的最佳实践。

---

## 概述

后端是一个基于 **Tauri v2** 的应用，使用 **Rust**（2021 版）编写。它提供终端管理（PTY）、Git 操作、SSH 连接和会话持久化功能——全部通过 Tauri IPC 命令暴露给 React 前端。

---

## 指南索引

| 指南 | 说明 | 状态 |
|------|------|------|
| [目录结构](./directory-structure.md) | 模块布局与文件组织 | 已填写 |
| [统一命令执行](./command-execution.md) | 执行 vs 编排边界、argv/script 两形态、shell 选择落点、禁止形态与护栏 | 已填写 |
| [命令指南](./command-guidelines.md) | Tauri 命令模式、状态访问、错误返回 | 已填写 |
| [类型安全](./type-safety.md) | 结构体、枚举、serde、Rust-TS 类型同步 | 已填写 |
| [错误处理](./error-handling.md) | anyhow、Result 模式、命令边界 | 已填写 |
| [并发指南](./concurrency-guidelines.md) | 线程、Mutex、tokio、PTY/SSH I/O、watcher 生命周期所有权契约 | 已填写 |
| [持久化与缓存](./persistence-and-cache.md) | `neeko.db` 连接池（r2d2 版本硬绑）、迁移链分派、通用 KV 缓存 `cache_entries`、前端 `PersistentKeyValueStore` / Port 契约与常见坑 | 已填写 |
| [质量指南](./quality-guidelines.md) | 代码风格、命名、平台特定代码 | 已填写 |
| [会话适配器](./conversation-adapter.md) | Agent 会话管理、适配器模式、Tauri 命令 | 已填写 |
| [ACP 模型选择](./agent-acp-model-selection.md) | ACP configOptions、模型发现三级定位、ModelInfo 形状、全量替换语义 | 已填写 |
| [Agent Chat 传输层对照](./agent-chat-transports.md) | 四条传输（ACP/serve/jsonl/pi-rpc）的协议事实与陷阱；新增传输必改的四处；Pi `agent_settled` 判据；**opencode serve 1.x/2.x 双栈（能力探测、端点矩阵、四个「200 但没做」陷阱）** | 已填写 |
| [窗口生命周期](./window-lifecycle.md) | 窗口关闭、Cmd+W 快捷键、跨平台事件交互、启动期最大化状态与平台配置合并语义、**应用内升级后的重启路径** | 已填写 |
| [应用内更新](./updater-domain.md) | 更新状态机、错误分类、下载/安装分离、事件与前端快照投影、签名信任链与扩展点 | 已填写 |
| [项目 Skill 同步](./project-skill-sync.md) | Project Tag Group、target Agent、项目本地部署与解绑契约 | 已填写 |
| [Git 域](./git-domain.md) | 历史展示范围（HEAD）、refs 分类、stash 查询、换行/路径契约、只读 git 语义单点注入、写后快照新鲜度 | 已填写 |
| [DAP 域](./dap-domain.md) | 调试域分层、断点单锁仓储、语言身份归一、事件端口、路径不降级 | 已填写 |
| [Agent Team 域](./team-domain.md) | 多 Agent 编排：库为真相源（启动必须 hydrate）、两相位（决策/执行）与执行参数推导、准入表（红线 15 落点）、凭证只下发一次、唯一异步边界 | 已填写 |
| [LSP 域](./lsp-domain.md) | 三通道模型、applyEdit 跨层转发契约、诊断单写点、失败诊断归属（证据锚键 + 环境同源）、F1-F7 重构台账 | 已填写 |
| [Agent Hooks 域](./agent-hooks-domain.md) | 外部 Agent CLI 状态上报：多实例坐标目录 + 上报端 fan-out、私有目录/文件权限、旧单文件迁移 | 已填写 |
| [Live Sessions 状态](./live-sessions-state.md) | 证据与仲裁：来源 rank（`Process > Hook > Cli > Screen > Activity`）、观察带轮次（旧轮立即作废 ⇒ 不需要权威门）、无证据即 `Unverified`、输出推断在类型上说不出「完成」 | 已填写 |
| [工作项域](./work-items-domain.md) | 统一任务中心的 Local Provider：分层与判据归属、v17→v18 建表、三条跨栈契约（清空语义 / `ref` 键名 / StagePlan 边单一产生点）、无入口的 `record_run` | 已填写 |
| [外部 Provider 域](./integrations-domain.md) | GitLab（`glab` CLI）与 Linear（Personal API Key + OS keychain）：凭据边界、非敏感状态契约、只读能力与错误脱敏 | 已填写 |

---

## 如何使用这些指南

对于每个指南文件：

1. 记录项目**实际使用的约定**（而非理想状态）
2. 包含来自代码库的**代码示例**
3. 列出**禁止模式**及原因
4. 添加团队踩过的**常见坑**

目标是帮助 AI 助手和新团队成员理解本项目的运作方式。

---

**语言**：所有文档以**中文**编写。

---

## 相关主题

| 主题 | 说明 |
|------|------|
| [安全配置](../security/index.md) | Tauri v2 权限配置 |
| [前端开发](../frontend/index.md) | React/TypeScript 前端指南 |
