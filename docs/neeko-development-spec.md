# Neeko 全栈架构规范（分层与依赖）

> 只写「分层职责与依赖方向」这类规范。可机械化的部分不在这里抄副本：
> 目录树 → `.trellis/spec/{backend,frontend}/directory-structure.md`；
> ESLint → `.eslintrc.cjs`；Clippy → `src-tauri/Cargo.toml` 的 `[lints]` + `src-tauri/src/lib.rs`；
> 命令清单 → `src-tauri/src/lib.rs` 的 `neeko_invoke_handler!`；红线 → 根 `AGENTS.md` 红线表。

---

## 1. 分层与依赖方向

两条单向流，下层不得反向引用上层：

```
前端：features/* → shared/*          （app/ 可引用两者）
后端：根级业务域 → common/           （common 不引用任何业务域、不含 #[tauri::command]）
桥接：前端 api/ → Tauri IPC → Rust commands → manager/service → common/
```

- **前端**：`shared/` 可被 `features/`、`app/` 引用；`features/` 可被 `app/` 引用，反向禁止。
  由 `import/no-restricted-paths` + 导入防火墙强制（见 `src/AGENTS.md`）。
- **后端**：`common/` 是纯基础设施（Git/PTY/SSH/文件等底层操作、错误、日志、通用工具）；
  根级业务域只保留命令入口与业务逻辑。
- **桥接**：`#[tauri::command]` 极薄，只做参数校验 + 调度（红线 6）。

## 2. 后端模块职责

| 文件 | 职责 | 约束 |
| --- | --- | --- |
| `commands.rs` | 接口层：接收前端 `invoke`、校验参数、调度 | 含 `#[tauri::command]`；不含业务逻辑 |
| `services.rs` / `manager.rs` | 业务逻辑层 | 无 Tauri 命令；依赖注入而非全局状态 |
| `types.rs` | 域内数据结构 | 字段 `pub`（交给 serde） |
| `mod.rs` | 只做 `mod` 声明 + `pub use` re-export | **禁止**业务 `fn` / `impl`（红线 9） |

- 域间协作经 `app_state.rs` 编排，**禁止业务域互相直接引用**。
- 基础设施能力下沉 `common/`（红线 1 的命令执行、红线 10 的平台适配都在那里）。
- 目录与模块清单以 `ls src-tauri/src` 为准；细则见 `.trellis/spec/backend/directory-structure.md`。

## 3. 前端模块职责

`features/<domain>/` 自带 `api/`（invoke 封装）、`components/`、`hooks/`、`store/`、`types/`、`index.ts`。

- 跨 feature 只允许导入 `store/`、`types/`、`api/`（白名单直导），其余走 `index.ts` 门面；
  `index.ts` 只导出公开组件与公开 hooks，**不含 store**。
- 禁止全局 barrel（`@/components/index.ts` 之类）。
- 细则见 `src/AGENTS.md`「模块导入/导出规范」与 `.trellis/spec/frontend/directory-structure.md`。

## 4. 自动化架构约束

| 机制 | 约束对象 | 落点 |
| --- | --- | --- |
| ESLint `import/no-restricted-paths` | 跨 feature / 反向依赖 | `.eslintrc.cjs` |
| ESLint `import/no-cycle` | 循环依赖 | 同上 |
| ESLint `check-file/*` | 命名：`.tsx` → PascalCase，`.ts` → camelCase，目录 → kebab-case | 同上 |
| Rust 可见性（`pub` / `pub(crate)`）+ Clippy | 模块隔离、禁止万能导入、禁止 `unwrap` 等 | `src-tauri/Cargo.toml` `[lints]`、`src-tauri/src/lib.rs` |
| 仓库护栏 `tools/guards/checks/` | 红线 1–17 的可机械化判据 | 见根 `AGENTS.md` 红线表 |

## 5. 数据流

```
UI 交互 → hook / store action → api/ 的 invoke → Rust command → manager/service → common/
                                                              ↓
                              Zustand store 更新 ← 事件 / 返回值投影
```

- 前端不直接写持久化：状态落盘的唯一出口是 Rust（`~/.neeko/sessions.json`、`~/.neeko/config.json`、`neeko.db`）。
- 长载荷走二进制流或分页，不做整体 JSON 返回（红线 4）；跨端事件名只来自常量单源（红线 5）。

## 6. 错误冒泡

底层原生错误（`rusqlite::Error`、`git2::Error`、`io::Error`…）必须在 manager / service / command 层
`map_err` 成 `AppError`（`src-tauri/src/common/error.rs`），禁止把底层信息直接抛给前端。
细则见 `.trellis/spec/backend/error-handling.md`。
