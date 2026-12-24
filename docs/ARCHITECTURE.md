# Neeko — 架构总览

> 只保留**不随代码漂移**的骨架：三层域模型、桥接契约原则、关键设计决策。
> 易变内容一律指向单源，不在本文抄副本：
>
> | 内容 | 单源 |
> | --- | --- |
> | 目录与模块 | `.trellis/spec/{backend,frontend}/directory-structure.md`、`ls` |
> | 分层与依赖规则 | [`neeko-development-spec.md`](neeko-development-spec.md) |
> | 领域术语 | [`../CONTEXT.md`](../CONTEXT.md)、[`domain-model.md`](domain-model.md) |
> | 类型 | Rust `*/types.rs` ↔ `src/shared/types/` |
> | 命令 | `src-tauri/src/lib.rs` 的 `neeko_invoke_handler!` |
> | 事件 | 前端 `src/shared/events.ts` + Rust 常量（红线 5） |
> | 状态 | `.trellis/spec/frontend/state-management.md` |
> | 红线 | 根 `AGENTS.md` 红线表 |

---

## 1. 三层域模型

```
┌──────────────────────────────────────────────────────┐
│  前端域（React / TypeScript）                         │
│  src/app/ + src/features/ + src/shared/              │
│  ── UI 状态、视图模型、瞬态选择                        │
├────────────────── Tauri IPC（JSON serde）────────────┤
│  桥接层                                              │
│  ── 命令注册表、DTO 契约、事件通道                     │
├──────────────────────────────────────────────────────┤
│  后端域（Rust）                                       │
│  src-tauri/src/                                      │
│  ── 领域逻辑、持久化、终端/进程资源                     │
└──────────────────────────────────────────────────────┘
```

三层只经桥接层的 DTO 契约相连：**跨域不共享类型**，每域有独立生命周期。

## 2. 后端域骨架

- **基础设施 `common/`**：不含 `#[tauri::command]`、不引用业务域。Git/PTY/SSH/文件等底层操作、错误、
  日志、执行器（`core::exec`）、缓存与持久化都在这里。
- **业务域（根级模块）**：`commands.rs`（极薄）+ `services.rs` / `manager.rs` + `types.rs` + `mod.rs`
  （只声明与 re-export，红线 9）。域清单以 `ls src-tauri/src` 为准。
- **组合根 `app/`**：`boot.rs` 负责启动顺序（日志/PATH → 注入状态 → 各域 `boot` → 注册命令处理器），
  `close.rs` 负责关闭协议；`app_state.rs` 是 `AppStateWrapper` 组装中心。
- **平台适配 `platform/`**：平台差异集中层（红线 10）。
- **域间协作**：经 `app_state.rs` 编排，禁止业务域互相直接引用。

## 3. 桥接层契约

- **命令**：唯一注册点是 `lib.rs` 的 `neeko_invoke_handler!`；命名 `verb_noun`（如 `stage_files`）。
  Command 层只做参数校验 + 调度（红线 6），核心逻辑在 manager/service。
- **类型对齐**：Rust DTO 与 `src/shared/types/` 一一对应；纯前端视图类型（`ActiveProjectAdapter`、
  `ProjectCommands` 等）只在 TS 侧。细则见 `.trellis/spec/backend/type-safety.md`。
- **事件**：名称只来自常量单源（红线 5）；事件名是地址、身份是数据 —— 只插值 opaque id。
- **载荷边界**：单次 Command 返回 JSON ≤ 2MB，大载荷走二进制流或分页（红线 4）。

## 4. 前端域骨架

- `app/` 组合根（`App.tsx` + `useAppShell` 主协调）；`features/<domain>/` 自带 api/components/hooks/store；
  `shared/` 放跨域组件、hooks、zustand store、类型与工具。
- 跨类型项目（local / wsl / remote）对消费方统一为 `ProjectCommands`（命令工厂）+
  `ActiveProjectAdapter`（判别联合）：**消费方不得自行 switch `ProjectType`**。
- Tab 模型是判别联合（`src/shared/types/tab.ts`），`TabGroup` 是终端的统一作用域容器。
- 状态分层：局部 `useState` → feature store → `shared/store/` 全局 store；同一事实只有一个派生点。

## 5. 关键架构决策

| # | 决策 | 理由 |
| --- | --- | --- |
| 1 | 三层域 + DTO 唯一边界 | 各域生命周期独立，只有 IPC 契约是共识 |
| 2 | Project 三态（local / wsl / remote），不在 Rust 侧合并成单一 struct | 三者的终端与视图语义不同，合并会泄漏差异 |
| 3 | 终端不挂在 WSL / Remote Project 上 | 远程终端 1:N、按需创建、由前端缓存托管（PTY 生命周期不绑 React 挂载） |
| 4 | 跨类型 Git/文件操作走 `ProjectCommands` 命令工厂 | 面板只面向接口，后端按环境分发 |
| 5 | Dock 布局属 UI 状态，持久化在 localStorage | 与域数据（`sessions.json`）的持久化生命周期不同 |
| 6 | 配置单一所有者 + 原子投影到 DOM | 两个所有者会互相重置；由 `check_config_owner_singleton` 钉住 |
| 7 | 换行边界：git 归一化视图可断言，工作区字节是不透明平台数据 | 红线 11；细则见 `.trellis/spec/unit-test/backend-testing.md` |
| 8 | 长载荷走二进制流 / 分页，不整体 JSON | 红线 4；膨胀机制见 `.trellis/spec/backend/command-guidelines.md` |
