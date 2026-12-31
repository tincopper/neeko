# 文件规模治理：死代码清理与高内聚重构

## Goal

在不改变任何功能语义的前提下，清理已证实的死代码与重复代码，并按「高内聚 / 低耦合 / 可复用」重构超千行的源文件。

**目标不是把文件压到某个行数**（`lsp-domain.md:661` 已记录「按行数硬切」是错误判据），而是消掉**职责错配**与**副本**。

## 背景（侦察结论，附证据）

全仓 git 跟踪源码中 >1000 行的文件共 54 个：Rust 生产码 33 · Rust 测试 5 · 前端生产码 3 · 前端测试 12 · `packages/` 1。

关键修正：**33 个 Rust 大文件中有 18 个的净生产码 <1000 行**，膨胀全部来自内联 `#[cfg(test)]`。真正净生产码 >1000 的只有 15 个。

### 已证实的死代码（可机械删除）

| # | 文件 | 行数 | 判据 |
| --- | --- | --- | --- |
| 1 | `src-tauri/src/session/model.rs` | 243 | 与 `session/types.rs` **逐字节相同**（`diff` 仅 4 行模块注释差异，注释自称 "alternate module path"）；全仓零引用 |
| 2 | `src-tauri/src/common/connection/model.rs` | 33 | 与 `common/connection/types.rs` **逐字节相同**（仅模块注释不同）；零引用 |
| 3 | `src-tauri/src/library/skill/model.rs` | 207 | 是 `library/skill/types.rs` 的**严格前缀子集**（`diff` = 单个 `109a110,203`）；零引用 |
| 4 | `src/features/git/components/gitlog/CommitDetailPanel.tsx` | 334 | 全仓零导入；`commitStatusIcon.ts:12` 的提及只是注释 |
| 5 | `src/shared/utils/projectAdapters.ts` | 30 | 全仓零导入 |
| 6 | `src/shared/utils/fileAsset.ts` | 8 | 全仓零导入；其所声称的 eslint 约束（禁直引 `convertFileSrc`）实际并未配置（`no-restricted-imports` 只禁 `invoke`） |
| 7 | `src/features/git/store.ts` | 3 | 自称 "backward compatibility" 的 re-export，零导入 |
| 8 | `src/features/git/components/gitlog/index.ts` | 2 | 只 re-export `GitLogPanel`，而 `GitLogPanel` 实际由 `@/features/git` 门面导出；零导入 |

合计 **850 行**。

### 已证实的重复代码

| # | 重复项 | 位置 | 判据 |
| --- | --- | --- | --- |
| 1 | `strip_ansi` | `common/text.rs:52`（canonical，正则 + ESC 快路径）· `conversation/text.rs:25`（同正则，无快路径） | 语义等价，可直接收敛 |
| 2 | `strip_ansi`（手写版） | `git/services/commit/prompt.rs:210` | **行为不同**：手写版会剥离 `\x1b[?25l` 这类 CSI 私有模式，正则版不会。不可盲替换 |
| 3 | `strip_ansi`（手写版 + 去 `\r` + trim） | `dap/attempts/providers/rust.rs:83` | 是 `strip_ansi + \r + trim` 的组合，需组合复用而非直接替换 |

### 已确认的架构问题（非死代码）

- `src-tauri/src/library/skill/commands.rs`：**56 个 `#[tauri::command]` + 20 个业务 helper**，净生产码 3195 行 → 违反**红线 6**（Command 层保持极薄）。
- `agent/team/manager.rs`（净 2376 行 / 156 方法）、`lsp/manager.rs`（净 2049 / 130）、`conversation/manager.rs`（净 1635 / 121）、`live_sessions/registry.rs`（净 1999 / 46）：聚合根职责过载。

## Requirements

1. **功能零变更**是本任务的一票否决项。任何行为差异（含 CSI 私有序列处理、日志输出、错误文案）都视为回归。
2. 删除死代码前必须给出「全仓零引用」的机器证据（`rg` 命令 + 输出），并在同一提交内完成。
3. 合并重复实现时，若两个实现**行为不完全等价**，禁止直接替换：要么保留差异并显式记录，要么把差异作为参数/包装层显式化。
4. 重构后必须有测试兜底：Rust 侧 `cargo test`，前端侧 `vitest`。
5. 遵守红线 6/9/10/15；不得引入新的跨域私有导入（`check_feature_firewall_coverage`）。
6. Rust 侧改动不得新增 clippy warning（当前 `cargo clippy --all-targets -D warnings` 为绿）。

## Acceptance Criteria

- [ ] AC1：第 1-8 项死代码全部删除，删除前后 `cargo clippy --all-targets -- -D warnings` 与 `pnpm type-check` 均绿。
- [ ] AC2：`conversation/text.rs::strip_ansi` 收敛到 `common::text::strip_ansi`，`cargo test` 全绿且行为不变。
- [ ] AC3：`git/services/commit/prompt.rs` 与 `dap/attempts/providers/rust.rs` 的 `strip_ansi` 差异被显式记录（注释或统一 helper 的参数），不静默改变行为。
- [ ] AC4：`library/skill/commands.rs` 的命令层瘦到只做「参数接收 + 校验 + 调度」，业务逻辑落 service；56 个命令签名与返回类型不变。
- [ ] AC5：`pnpm check:quick` 绿；`cargo test` 全绿；`vitest run` 全绿。
- [ ] AC6：每个被改动的超千行文件，净生产码下降；且没有在报告中把「内联测试搬移」当作生产码削减。
- [ ] AC7：全仓只剩 1 份 `strip_ansi` 实现 + 1 个域内薄包装；`cargo test` 全绿。

## Acceptance Criteria（本任务不承诺）

- Rust 文件规模 ratchet 门禁、前端 store 规模盲区、4 个 god-object manager 的按域拆分 ——
  均记录在 `design.md` §7「建议后续」，不在本任务验收范围内。

## Out of Scope

- 不追求任何统一的「500 行」目标（对前端过松：已有 300 行门禁；对 Rust 过紧：无门禁先例，且会逼人拆 `types.rs` 这类数据定义文件）。
- 不拆前端测试文件（12 个 >1000 行）：测试的拆分判据是按被测行为分组，行数无信息量。
- 不处理 `packages/dsh-neeko`（独立包，门禁豁免）。
- 不重写 4 个 god-object manager 的全部职责（`team/manager.rs` / `lsp/manager.rs` /
  `conversation/manager.rs` / `live_sessions/registry.rs`）—— 按域拆分各自独立成任务。
- 不加 Rust 文件规模 ratchet 门禁（见 `design.md` §7）。

## Notes

- 基线行数台账 `tools/guards/ledger/component_size.json` 中 `CommitDetailPanel.tsx` 记为 346 行；删除后需同步台账（否则 `check_component_size` 会因「登记失效」判失败）。

---

## 追加需求（500 行治理）

> 2026-12-30 追加。原 PRD 把「500 行目标」列为 Out of Scope；本需求**推翻**该决定。

把生产源文件的规模红线收到 **500 行**，并使其成为可执行的门禁。

### 实测盘子（净生产码：排除测试文件与 `#[cfg(test)]` 块）

- 全仓 `>500` 行的生产文件 **64 个**，合计 **55,915 行**
- 分布：`>2000` 4 个 · `>1500` 9 个 · `>1000` 19 个 · `>800` 30 个 · `>600` 55 个
- 全部削到 ≤500 需移除 **23,915 行**

### 判据发现（决定治理方式）

对 64 个文件做函数级重复检测：**跨文件完全相同的函数体只有 1 组**（`now_millis`，两处）。
即这些文件不是「复制粘贴」，而是**职责过载** —— 削减只能靠按职责拆分，不能靠去重。

### 验收

- [x] AC8：新增 ratchet 护栏 `check_file_size`（≤500），新文件越线即 CI 红，存量只许缩小
- [x] AC9：护栏自带单测，并现场反证「501 行新文件判红」
- [x] AC10a：完成一个真实削减并证明公开面零变更（`shortcutRegistry.ts` 754 → 444）
- [x] AC10b：7 个 god 文件已按职责拆分（`team/manager`、`editorStore`、`lsp/manager`、
  `live_sessions/registry`、`conversation/manager`、`skill/commands`、`shortcutRegistry`），
  每个拆后单文件 ≤500；`>500` 由 64 个降到 57 个
- [x] AC10c：又拆 5 个 1000+ 文件（`lsp/commands`、`library/mcp/commands`、`acp`、`dap/session`、
  `agent/team/admission`）；`>500` 由 57 个降到 47 个
- [x] AC10d：全部生产源文件已降至 ≤500 行；最终扫描 1715 个文件，0 个越线，0 条基线残留
