# 执行计划：文件规模治理

## 验证命令（每批收尾必跑）

```bash
# Rust 侧（B1/B3/B4）
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml

# 前端侧（B2）
pnpm type-check
pnpm lint:fe
pnpm test:fe

# 收尾（全量）
pnpm check:quick
```

`check:quick` 是本仓开发循环的唯一检查；`check` 由 pre-push / CI 兜底，不主动跑。

---

## B1 — Rust `model.rs` 影子副本

- [ ] **B1.0** 留存证据：跑 `design.md` §2 的三条命令，输出记入本文件末尾
- [ ] **B1.1** 删 `src-tauri/src/session/model.rs`，删 `session/mod.rs` 的 `pub mod model;`
- [ ] **B1.2** 删 `src-tauri/src/common/connection/model.rs`，删 `common/connection/mod.rs` 的 `pub mod model;`
- [ ] **B1.3** 删 `src-tauri/src/library/skill/model.rs`，删 `library/skill/mod.rs` 的 `pub mod model;`
- [ ] **B1.4** 验证：`cargo clippy --all-targets -- -D warnings` + `cargo test`
- [ ] **回滚点**：三处独立，任一处失败单独 revert 该处

**验收**：clippy 绿、test 绿、三文件不再存在。

---

## B2 — 前端孤儿文件

- [ ] **B2.0** 逐个复核零入边（`design.md` §3 的列表），确认非入口/非测试
- [ ] **B2.1** 删除 5 个孤儿文件
- [ ] **B2.2** 删除 5 个内部 barrel（先确认 `@/features/x` 门面不依赖它们）
- [ ] **B2.3** 从 `tools/guards/ledger/component_size.json` 移除 `CommitDetailPanel.tsx` 条目
- [ ] **B2.4** 验证：`pnpm type-check` + `pnpm lint:fe` + `pnpm test:fe`
- [ ] **B2.5** 跑 `pnpm guards run check_component_size` 确认台账一致
- [ ] **回滚点**：全部为删除；`git checkout -- <path>` 逐文件恢复

**验收**：type-check 绿、eslint 绿、vitest 绿、component_size 护栏绿。

---

## B3 — `strip_ansi` / `truncate` 收敛

- [ ] **B3.0** 确认现有测试没有断言「CSI 私有模式应保留」
- [ ] **B3.1** 升级 `common/text.rs::strip_ansi` 为完整 CSI 语法（保留无 ESC 快路径）
- [ ] **B3.2** 补 `common/text.rs` 单测：`?25l` / `1;31m` / 无 ESC / UTF-8 / 空串
- [ ] **B3.3** 删 `conversation/text.rs::strip_ansi`，10 个消费者改 `crate::common::text::strip_ansi`
- [ ] **B3.4** `conversation/text.rs::truncate` 改用 `common::text::char_prefix`
- [ ] **B3.5** 删 `git/services/commit/prompt.rs::strip_ansi`，改调 canonical
- [ ] **B3.6** 删 `dap/attempts/providers/rust.rs::strip_ansi`，改调 canonical + 域内薄包装（去 `\r` + trim）
- [ ] **B3.7** 验证：`cargo clippy --all-targets -- -D warnings` + `cargo test`
- [ ] **回滚点**：B3.1 是全局行为变更点 —— 若 `cargo test` 出现任何失败，**整个 B3 回滚**，不逐处修

**验收**：全仓仅剩 1 个 `strip_ansi` 实现 + 1 个域内薄包装；`cargo test` 全绿。

---

## B4 — `library/skill/commands.rs` 命令层瘦身

- [ ] **B4.0** 建立迁移映射表：56 个命令 → 各自依赖的 helper，逐一列出
- [ ] **B4.1** 新建 `library/skill/paths.rs`，原样搬入 5 个纯路径函数（`pub(crate)`）
- [ ] **B4.2** 新建 `library/skill/service.rs`，原样搬入业务编排 helper
- [ ] **B4.3** `commands.rs` 只保留 56 个命令 + 参数校验 + 委派
- [ ] **B4.4** `library/skill/mod.rs` 声明新模块（只 `mod` + `pub use`，红线 9）
- [ ] **B4.5** 验证：`cargo clippy --all-targets -- -D warnings` + `cargo test` + `git diff -w` 复核「只搬移、零逻辑变更」
- [ ] **B4.6** 核对 56 个命令名与 `lib.rs::neeko_invoke_handler!` 注册表一一对应
- [ ] **回滚点**：`library/skill/commands.rs` 单文件回滚 + 删两个新文件

**验收**：56 个命令签名与注册零变更；`commands.rs` 无业务 helper；clippy/test 绿；`git diff -w` 无逻辑改动。

**不做**：不在 B4 内重构任何命令的行为，不合并命令，不改返回类型。

---

## 收尾

- [ ] **F1** `pnpm check:quick` 绿
- [ ] **F2** 统计报告：删除行数、净生产码变化（**内联测试搬移不得计入**）
- [ ] **F3** 同步 spec：把「重复实现收敛判据」（`design.md` §6 的三条原则）写入 `.trellis/spec/backend/quality-guidelines.md`
- [ ] **F4** `task.py archive` + `add_session.py --no-commit`（bookkeeping 提交，不提交代码）

---

## 侦察证据（B1.0 留存）

```
$ diff src-tauri/src/session/model.rs src-tauri/src/session/types.rs
1c1
< //! Types for session persistence and migration (alternate module path).
---
> //! Types for session persistence and migration.

$ diff src-tauri/src/common/connection/model.rs src-tauri/src/common/connection/types.rs
1c1
< //! SSH connection model types.
---
> //! SSH connection types (authentication methods).

$ diff src-tauri/src/library/skill/model.rs src-tauri/src/library/skill/types.rs
109a110,203
> // -- Prompt Record --
> ...（types.rs 独有的 94 行：PromptRecord / PromptVariableRecord / McpServerRecord）

$ rg -n "session::model|skill::model|connection::model" src-tauri/src
（无输出，exit=1）
```

## 执行结果

| 批次 | 结果 | 验证 |
| --- | --- | --- |
| B1 | 删 3 个 `model.rs`（483 行） | clippy `-D warnings` 绿 · `cargo test` 4312 passed |
| B2 | 删 10 个前端孤儿（412 行）+ 台账 1 条 | type-check / eslint / vitest 绿 · component_size 基线 59→58、残留 0 |
| B3 | 4 份 `strip_ansi` → 1 份 + 1 个域内包装 | clippy 绿 · `cargo test` 4312 passed |
| B4 | `commands.rs` 3214 → 2270，业务 helper 20 → 0；新增 `dto`/`paths`/`service` | clippy 绿 · `cargo test` 4312 passed · 56 命令注册零漂移 |

全量：`pnpm check:quick` **49 条护栏全绿**；tracked diff `+62 / -1935`。

**诚实说明**：B4 的收益是**内聚**而非行数 —— skill 域总量 3214 → 3274（+60，来自新文件头与显式导入）。
`commands.rs` 2270 行仍 >1000，因为 56 个命令的路由 + 签名本身就要占 ~1200 行；进一步下降需要把命令按子域
（skill / tag / git / project / agent / marketplace / prompt）拆成 `commands/` 子模块，属于独立设计决策。

### B4 未覆盖

多个命令函数体内仍内联了业务逻辑（`install_from_skillssh` 142 行、`get_agent_skills_cmd` 121、
`apply_project_skills_cmd` 116、`import_skills_to_project_cmd` 100）。本次只做「共享 helper 外迁」，
未重写任何命令体 —— 重写会改变行为，需要独立任务与逐命令测试。


---

## 追加执行记录（500 行治理）

- [x] **G1** 新建 `tools/guards/checks/check_file_size.py`（ratchet，`max_lines=500`，净生产码口径）
- [x] **G2** 脚本生成 `tools/guards/ledger/file_size.json`（64 条基线，禁手抄）
- [x] **G3** 新建配套单测 `tools/guards/tests/test_check_file_size.py`
- [x] **G4** 现场反证：新造 501 行文件 → 护栏判红；删除后转绿
- [x] **G5** 第一个削减：`shortcutRegistry.ts` 754 → 444（抽 `shortcutActions.ts`）
- [x] **G6** `pnpm check:quick` **50 条护栏全绿**

### 当前状态（G6 之后）

| 指标 | 值 |
| --- | --- |
| 扫描生产文件 | 1397 |
| 基线（>500） | 64 个 |
| 当前实际 >500 | **63 个**（合计 55,167 行） |
| 超基线条目（回涨） | **0** |
| 削到 ≤500 还需 | 23,667 行 |

---

## 追加执行记录 2（两个 god 文件的按职责拆分）

- [x] **H1** `agent/team/manager.rs`（净 2376）拆成 `manager/` 下 11 个模块，最大 `tasks.rs` 净 491
- [x] **H2** `shared/store/editorStore.ts`（1813）拆成组合根（56）+ `editor/` 下 10 个模块，最大 `tabLifecycleSlice.ts` 454
- [x] **H3** 修复拆分引入的门禁失效（见下）
- [x] **H4** 全量验证：`cargo test` 4312 passed · `vitest` 1096 文件 / 10353 passed · `pnpm check:quick` 50/50

### H3：拆分暴露的隐藏耦合

`manager.rs` 拆分后，`check_invariant_enforcement` 立刻判红 7 处：
`tools/guards/ledger/invariants.json` 有 6 条 `kind: test` 和 1 条 `kind: structure`
的落点写着 `src-tauri/src/agent/team/manager.rs`，文件不再存在。

**教训**：文件路径在**两本台账**里被引用 —— `file_size.json`（规模）与 `invariants.json`（不变量落点）。
拆文件时必须同时检查后者，否则「规模还债」会打破「不变量可执行」这条正交约束。
修法：6 条 test 落点改指 `manager/tests.rs`，1 条 structure 落点改指 `manager/signals.rs`
（`note_signal_seq` 的实际所在地）。

### 最终状态

| 指标 | 值 |
| --- | --- |
| 扫描生产文件 | 1417 |
| 当前 >500 | **61 个**（50,978 行） |
| 基线 | 62 条（0 残留，0 回涨） |
| 削到 ≤500 还需 | 20,478 行 |
| tracked diff | +128 / −9,173 |

### 仍未动的前四名

`library/skill/commands.rs`（2114）· `lsp/manager.rs`（2037）· `live_sessions/registry.rs`（1984）·
`conversation/manager.rs`（1627）。四个都需要该域的领域知识，各自独立成任务。

---

## 追加执行记录 3（剩余四个 god 文件）

- [x] **I1** `lsp/manager.rs`（净 2037）→ `manager/` 11 个模块，最大 `close.rs` 323
- [x] **I2** `live_sessions/registry.rs`（净 1984）→ `registry/` 10 个模块，最大 `report.rs` 305
- [x] **I3** `conversation/manager.rs`（净 1627）→ `manager/` 7 个模块，最大 `scan.rs` 406
- [x] **I4** `library/skill/commands.rs`（净 2114）→ `commands/` 10 个模块，最大 `skill.rs` 436
- [x] **I5** 复核：`cargo clippy -D warnings` 绿 · `cargo test` 4312 passed · `check:quick` 50/50

### I4 的两处非纯搬移（值得记住）

1. **`pub use x::*` 而非显式列举**。`#[tauri::command]` 会在每个命令旁生成
   `#[doc(hidden)] pub mod __cmd__<name>`；`pub use skill::get_managed_skills;` 不会带走它，
   `generate_handler!` 会报 `cannot find __cmd__refresh_skill_metadata`。
   所以 `commands/mod.rs` 必须 glob re-export，先例是 `git/commands/mod.rs`。
2. **`commands.rs` 里 3 个 `mod tests` 搬去 `tests.rs` 后要拍平一层**，
   否则测试路径变成 `commands::tests::tests::...`（`module_inception`）。

### 最终状态

| 指标 | 闸门首版 | 现在 |
| --- | --- | --- |
| 扫描生产文件 | 1431 | 1452 |
| 基线条数 | 64 | 57 |
| 当前 >500 | 64 个 / 55,915 行 | **57 个 / 43,216 行** |
| 削到 ≤500 还需 | 23,915 行 | **14,716 行** |

### 已拆的 7 个 god 文件（原始净生产 → 现最大单文件）

| 原文件 | 净生产 | 拆后最大 |
| --- | ---: | ---: |
| `agent/team/manager.rs` | 2376 | 491 |
| `shared/store/editorStore.ts` | 1813 | 454 |
| `library/skill/commands.rs` | 2114 | 436 |
| `conversation/manager.rs` | 1627 | 406 |
| `lsp/manager.rs` | 2037 | 323 |
| `live_sessions/registry.rs` | 1984 | 305 |
| `shared/utils/shortcutRegistry.ts` | 754 | 444 |

**代价必须记下来**：拆分后各模块的生产码合计比原文件多约 725 行
（每文件一份 header + import 块 + `impl` 包装）。收益是「单文件可读 / 可审查」，
不是总量下降。**不要把这 725 行当成回涨**，也不要为了抵消它去合并内聚的模块。

### 仍然最大的五个

`agent/team/mcp/dispatch.rs` 1605 · `library/store.rs` 1393 · `agent/team/store.rs` 1256 ·
`agent/team/execution.rs` 1243 · `lsp/session/instance.rs` 1159。

---

## 追加执行记录 4（1000+ 档五个）

- [x] **J1** `lsp/commands.rs`（净 1112）→ `commands/` 7 个生产模块，最大 `session.rs` 330
- [x] **J2** `library/mcp/commands.rs`（净 1080）→ `commands/` 9 个生产模块，最大 `tag_group.rs` 210
- [x] **J3** `agent/chat/adapter/acp.rs`（净 1021）→ `acp/` 4 个生产模块，最大 `adapter.rs` 447
- [x] **J4** `dap/session.rs`（净 991）→ `session/` 4 个生产模块，最大 `lifecycle.rs` 403
- [x] **J5** `agent/team/admission.rs`（净 939）→ `admission/` 4 个生产模块，最大 `table.rs` 345

### J 批的两个新坑

1. **源码扫描型测试会随拆分失效**。两处测试用 `include_str!` / `fs::read_to_string`
   读源文件做结构断言：
   - `agent/team/admission/tests.rs`：`include_str!("admission.rs")` 改为拼接 5 个生产文件
   - `src-tauri/tests/unit/agent_model_dispatch_test.rs`（**域外文件**）：
     读 `adapter/acp.rs` 改为拼接 `acp/adapter.rs` + `acp/translate.rs`
   拆文件前先 `rg "include_str!|read_to_string\\(\"src" src-tauri/` 能省一轮红。
2. **子代理只 format 自己新建的文件，会漏**。`admission/tests.rs` 没跑 rustfmt，
   `pnpm check:quick` 的 `lint_rust_all_targets`（fmt --check）判红。
   收尾必须由主会话跑一次 `cargo fmt --all -- --check`。

### 最终状态

| 指标 | 闸门首版 | 现在 |
| --- | --- | --- |
| 扫描生产文件 | 1431 | 1514 |
| 基线条数 | 64 | **47** |
| 当前 >500 | 64 个 / 55,915 行 | **47 个 / 31,417 行** |
| 削到 ≤500 还需 | 23,915 行 | **7,917 行** |

### 本批拆后合计（原始 → 拆后合计 / 最大单文件）

| 原文件 | 原净 | 拆后合计 | 最大 |
| --- | ---: | ---: | ---: |
| `lsp/commands.rs` | 1112 | 1192 | 330 |
| `library/mcp/commands.rs` | 1080 | 1169 | 210 |
| `agent/chat/adapter/acp.rs` | 1021 | 1052 | 447 |
| `dap/session.rs` | 991 | 1038 | 403 |
| `agent/team/admission.rs` | 939 | 971 | 345 |

### 仍然最大的六个

`lsp/plugin/types.rs` 1019 · `shared/utils/terminal.ts` 1005 · `common/file/watcher/manager/core.rs` 993 ·
`agent/team/view.rs` 870 · `terminal/services.rs` 857 · `app_state.rs` 843

---

## 追加执行记录 5（清零与边界修复）

- [x] **K1** 处理剩余 17 个文件，最终 3 个边界文件（`common/agent/types.rs`、
  `lsp/external_root_list.rs`、`terminal/router.rs`）均降到 ≤500
- [x] **K2** `library/skill/commands` DTO 兼容 re-export：旧路径
  `crate::library::skill::commands::<Dto>` 保持可用
- [x] **K3** 完成红线 6 / AC4：技能安装、Agent 扫描、项目技能同步/导入/启停/移除全部下沉到
  `library/skill/service.rs` 的业务服务模块；命令文件只保留边界调度
- [x] **K4** 修复 `check_platform_imports` 对函数参数 `#[cfg]` 的误判，并补回归测试；
  `terminal/services` 拆分后的平台独占导入不再误报
- [x] **K5** 空债务语义：`check_file_size` 允许 `baseline: {}`，并有 ledger 单测；空基线代表债务清零，
  不是护栏失效
- [x] **K6** 最终验证：Rust 4312 passed / 15 ignored；Vitest 1096 文件 / 10353 tests；
  `pnpm check:quick` 50/50；`cargo fmt --check` 通过

### 最终指标

| 指标 | 最终值 |
| --- | ---: |
| 扫描生产文件 | 1715 |
| `>500` 文件 | **0** |
| `file_size.json` 基线 | **0 条** |
| 总削减债务 | 23,915 行 → **0** |
| Rust 测试 | **4312 passed / 15 ignored** |
| 前端测试 | **10353 passed** |
| 快速护栏 | **50/50 passed** |

### AC4 服务边界

独立审查曾发现「拆小文件但命令体仍然编排业务」的问题。最终修复后，以下流程全部由
`library/skill/service.rs` 及其职责子模块拥有：skills.sh 安装、Agent 技能目录扫描、项目技能应用、
项目技能导入、单 Agent 启停、全 Agent 启停、项目技能移除。`commands/*.rs` 只接收参数、取 State、
调用 service、返回结果。DTO 仍通过 `commands/mod.rs` re-export，兼容旧公开路径。

---

## 追加执行记录 6（AC4 全量收口）

前一次独立审查只确认了部分 service 抽取，最终补齐了**全部 56 个命令**：

| 命令文件 | 净行数（拆分前 → 现在） | service |
| --- | --- | --- |
| `commands/skill.rs` | 436 → 142 | `commands/skill_service.rs` |
| `commands/tag.rs` | 215 → 134 | `commands/tag_service.rs` |
| `commands/project.rs` | 229 → 80 | `commands/project_binding_service.rs` |
| `commands/install.rs` | 110 → 42 | `commands/install_service.rs` |
| `commands/prompt.rs` | 150 → 91 | `commands/prompt_service.rs` |
| `commands/sync.rs` | 76 → 52 | `commands/sync_service.rs` |
| `commands/marketplace.rs` | 118 → 46 | `marketplace_service.rs` 扩展 |
| `commands/agent.rs` | 260 → 76 | `agent_service.rs` 扩展 |
| `commands/project_skill.rs` | 110 → 96 | `project_service.rs` 扩展 |

- 结构审计：56 个命令体平均 1 条语句（`import_skills_to_project_cmd` 是 2 条空值守卫 + 1 条调用，属允许的标量校验）；命令体内 `std::fs` / `store.<method>` / `for|while` / `run_blocking` / `.emit(` / DTO 构造均为 0 命中。
- 56 个命令名/签名/`#[tauri::command]` 属性与 `neeko_invoke_handler.rs` 注册 1:1，无缺失、无多余。
- `commands/mod.rs` 的 `pub use super::dto::*;` 保留旧 DTO 公开路径。
- 独立复核（trellis-check，最终轮）：**无 Blocker/P1**；4 条 P2/P3 均已处理或记录：
  - `directory-structure.md` 的 `skill/commands` 树与表格已同步
  - `check_blocking_fs_in_commands.py` docstring 的旧路径已更新
  - 9 个 `commands/*_service.rs` 为未跟踪新文件（提交时需 `git add -A`，否则仅提交已暂存的命令文件会让构建失败）
- 最终验证：`cargo fmt --check` 通过 · `cargo clippy --all-targets -D warnings` 绿 · `cargo test` **4312 passed / 15 ignored** · `vitest` **1096 文件 / 10353 tests** · `pnpm check:quick` **50/50** · `check_file_size` 1721 文件 / 基线 0 / 0 越线。
