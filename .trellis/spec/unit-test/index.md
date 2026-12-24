# 单元测试指南

> 前端（TypeScript/React）和后端（Rust/Tauri）的测试标准。

---

## 概述

本项目使用：
- **前端**：[Vitest](https://vitest.dev/) + [React Testing Library](https://testing-library.com/docs/react-testing-library/intro/)
- **后端**：Rust 内置测试框架（`cargo test`）+ [tempfile](https://docs.rs/tempfile/) 用于文件系统测试

前端测试中所有 Tauri IPC API（`invoke`、`listen`、`emit`）都被 mock。后端测试专注于 Manager 逻辑和纯函数——不需要运行 Tauri 应用。

---

## TDD 开发流程

流程与硬约束（Red-Green-Refactor、覆盖率、合入门槛）单一事实源在根 `AGENTS.md`「TDD 开发模式」。
本目录只放各侧的测试落地形态（前端 / 后端分别见下表）。

---

## 指南索引

| 指南 | 说明 | 状态 |
|------|------|------|
| [前端测试](./frontend-testing.md) | Vitest 配置、Hook/组件测试、Tauri API mock | 已填写 |
| [后端测试](./backend-testing.md) | Rust 单元测试、git2 临时仓库、存储测试 | 已填写 |
| [Mock 策略](./mock-strategies.md) | Tauri invoke mock、xterm mock、平台存根 | 已填写 |
| [真实源确定性](./real-source-determinism.md) | 断言只承诺 `≥`；且**不为第三方 OS 契约建真实流**（成本 100% CPU / debug 放大百倍） | 已填写 |
| [变异验证](./mutation-verification.md) | 证明断言真的能红；0 红必须查到底 | 已填写 |

---

## 测试理念

### 测试什么

| 优先级 | 目标 | 原因 |
|--------|------|------|
| **P0** | 纯函数与工具类 | 零依赖，投入产出比最高 |
| **P0** | 数据模型序列化 | 捕获 Rust-TS 类型偏差 |
| **P1** | Manager 逻辑（Rust） | 核心业务逻辑 |
| **P1** | 自定义 Hooks（TS） | 驱动 UI 的状态逻辑 |
| **P2** | Git 操作 | 可用临时仓库测试 |
| **P2** | 存储持久化 | 可用临时目录测试 |
| **P3** | 组件渲染 | 验证关键 UI 行为 |

### 不需要单元测试的内容

- **PTY/终端 I/O** —— 需要真实 OS 资源，使用 E2E 测试
- **SSH 连接** —— 需要真实服务器，使用集成测试
- **Tauri 命令包装层** —— Manager 的薄封装，直接测试 Manager
- **CSS 样式** —— 视觉回归测试是独立的关注点

### 指导原则

0. **全绿不等于有效** —— 一份全绿的套件只证明「代码满足这些断言」，不证明「断言能抓住缺陷」。
   每个新断言至少做一次变异（改坏实现，确认变红），`0 红` 必须查到底。
   详见 [变异验证](./mutation-verification.md)。
1. **测试内部逻辑，而非框架包装** —— 测试 `ProjectManager.add_project()`，而非 `#[tauri::command] fn add_project()` 包装层
2. **真实优于 mock** —— 使用真实的临时 git 仓库，而非 mock git2。
   **对偶条款**：真实源只承诺「至少一次」可达，断言必须单向（`≥`），不得对事件观察者做
   精确集合 / 绝对零断言。判定表、正/反例与观察原语见
   [真实源测试的确定性契约](./real-source-determinism.md)。
3. **在边界处 mock** —— 前端 mock Tauri IPC（`invoke`/`listen`），不 mock React 内部逻辑
4. **每个测试聚焦一个断言** —— 每个测试验证一个行为

---

## 运行测试

### 前端

```bash
pnpm test:fe           # 单次运行（push 档用它）
pnpm test:fe:watch     # 监听模式
pnpm test:fe:coverage  # 带覆盖率运行 —— CI 的门（地板定义在 vitest.config.ts）
pnpm test              # 三套串接（前端 + Rust + host）
```

### 后端

```bash
pnpm test:rust             # 所有测试（lib + integration；push 档与 CI 用它）
pnpm test:rust:coverage    # 带行覆盖率地板（cargo-llvm-cov，CI 的 backend-coverage job）
cd src-tauri && cargo test agent  # 匹配 "agent" 的测试（本地筛选用）
```

---

## 测试文件命名与位置

### 前端

测试文件**与被测源码同层**，放在 `__tests__/` 目录下（`vitest.config.ts` 的 `include` 就是 `src/**/__tests__/*.{test,spec}.{ts,tsx}`）：

```
src/
├── testing/                            # 跨 feature 的测试基建
│   ├── setup.ts                        # 全局测试配置（Tauri API mock，setupFiles 指向它）
│   ├── factories.ts                    # 共享测试数据工厂
│   └── tauriCore.ts
├── shared/
│   ├── utils/
│   │   ├── platform.ts
│   │   └── __tests__/platform.test.ts  # 工具函数测试（与被测文件同层）
│   └── store/
│       ├── projectStore.ts
│       └── __tests__/projectStore.test.ts
└── features/
    └── project/
        └── components/
            ├── ProjectItem.tsx
            └── __tests__/ProjectItem.test.tsx
```

测试文件通过相对路径导入源码：

```typescript
import { IS_WINDOWS } from '../../utils/platform';
import { useToast } from '@/shared/hooks/useToast';
```

### 后端

测试位于源代码同一文件中，在 `#[cfg(test)]` 模块内：

```rust
// src-tauri/src/agent.rs

pub struct AgentManager { ... }

impl AgentManager { ... }

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_something() { ... }
}
```
