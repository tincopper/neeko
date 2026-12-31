# 技术设计：文件规模治理

## 1. 总体策略

分四个批次，**风险与收益反向排序**：先做零风险的机械删除，再做需要设计判断的重构。每批独立可编译、可测、可回滚。

| 批次 | 内容 | 风险 | 收益 |
| --- | --- | --- | --- |
| B1 | 删除 3 个 Rust `model.rs` 影子副本 | 零 | 483 行死码 |
| B2 | 删除前端 6 个孤儿文件 + 5 个内部 barrel | 零 | ~400 行死码 |
| B3 | `strip_ansi` / `truncate` 收敛到 `common::text` | 低 | 消除 4 份实现 |
| B4 | `library/skill/commands.rs` 命令层瘦身（红线 6） | 中 | 净 3195 → 命令层 <300 |

**不在本任务内**：4 个 god-object manager（`team/manager.rs` 净 2376、`lsp/manager.rs` 净 2049、`conversation/manager.rs` 净 1635、`live_sessions/registry.rs` 净 1999）。它们的拆分是**按域设计的重构**，每个都足以独立成任务，且需要该域的领域知识。把它们塞进本任务会得到一个不可审查的巨型 diff。

## 2. B1：Rust `model.rs` 影子副本

三个文件都是 `types.rs` 的副本或前缀副本，且全仓零引用。

### 证据（必须随提交记录）

```bash
# 1. 逐字节相同
diff src-tauri/src/session/model.rs src-tauri/src/session/types.rs            # 仅 4 行模块注释差异
diff src-tauri/src/common/connection/model.rs src-tauri/src/common/connection/types.rs  # 仅 4 行

# 2. library/skill/model.rs 是 types.rs 的严格前缀
diff src-tauri/src/library/skill/model.rs src-tauri/src/library/skill/types.rs  # 单个 hunk: 109a110,203

# 3. 零引用
rg -n "session::model|skill::model|connection::model" src-tauri/src   # 无输出
```

### 变更

| 文件 | 变更 |
| --- | --- |
| `src-tauri/src/session/model.rs` | 删除 |
| `src-tauri/src/session/mod.rs` | 删 `pub mod model;` |
| `src-tauri/src/common/connection/model.rs` | 删除 |
| `src-tauri/src/common/connection/mod.rs` | 删 `pub mod model;` |
| `src-tauri/src/library/skill/model.rs` | 删除 |
| `src-tauri/src/library/skill/mod.rs` | 删 `pub mod model;` |

### 回滚

`git revert` 即可；三个文件互不相干，可分别回滚。

## 3. B2：前端孤儿文件

### 判据（机器可复现）

对每个文件做「零入边」检查：解析全仓所有 `import ... from` / `import('...')` 说明符，解析 `@/` 别名与扩展名后，没有任何文件解析到它。

已确认零入边且**非入口/非测试/setup** 的文件：

| 文件 | 行数 | 处置 |
| --- | --- | --- |
| `src/features/git/components/gitlog/CommitDetailPanel.tsx` | 334 | 删（`commitStatusIcon.ts:12` 的提及是注释） |
| `src/shared/utils/projectAdapters.ts` | 30 | 删 |
| `src/shared/utils/fileAsset.ts` | 8 | 删（其声称的 eslint 约束实际未配置） |
| `src/features/git/store.ts` | 3 | 删（自述 backward-compat，无消费者） |
| `src/features/git/components/gitlog/index.ts` | 2 | 删（`GitLogPanel` 由 `@/features/git` 门面导出） |

内部 barrel（同 feature 自环门面，违反 `src/AGENTS.md` 导入规范第 5 条，零入边）：

`src/features/theme/index.ts` · `src/features/notification/components/index.ts` ·
`src/features/lsp/adapters/index.ts` · `src/features/runner/exec/index.ts` ·
`src/features/project/components/index.ts`

### 需要同步的台账

`tools/guards/ledger/component_size.json` 的 `baseline` 里登记了
`src/features/git/components/gitlog/CommitDetailPanel.tsx`；删除后必须同步移除该条目，
否则 `check_component_size` 会以「登记失效」判失败。

### 明确不删

`src/app/main.tsx`（Vite 入口）· `src/testing/setup.ts`（vitest setup）·
`src/shared/types/identity.test-d.ts`（类型测试）· 其余被 `@/features/*` 门面间接使用的模块。

## 4. B3：`strip_ansi` 收敛

### 现状

| 实现 | 位置 | 语法覆盖 | 附加行为 |
| --- | --- | --- | --- |
| `common::text::strip_ansi` | `common/text.rs:52` | `ESC [ [0-9;]* [a-zA-Z]` | ESC 快路径 |
| `conversation::text::strip_ansi` | `conversation/text.rs:25` | 同上（正则复制） | 无（10 个消费者） |
| `git::services::commit::prompt::strip_ansi` | `git/services/commit/prompt.rs:210` | 手写：`ESC [` 后扫到字母 | 无 |
| `dap::attempts::providers::rust::strip_ansi` | `dap/attempts/providers/rust.rs:83` | 手写：`ESC [` 后扫到字母 | 额外去 `\r` + `trim` |

### 关键差异（决定设计）

手写版会剥离 **CSI 私有模式**（`\x1b[?25l` 隐藏光标、`\x1b[?2004h` 括号粘贴），
正则版 `[0-9;]*` 在遇到 `?` 时匹配失败，**会漏掉**。

**结论：手写版是更完整的实现，正则版有缺陷。** 因此收敛方向是「升级 canonical」，而不是「降级手写版」。

### 变更

1. `common/text.rs::strip_ansi` 升级为完整 CSI 语法
   （`ESC [` + 参数字节 `[0-?]*` + 中间字节 `[ -/]*` + 终止字节 `[@-~]`），保留无 ESC 快路径。
2. `conversation/text.rs` 删除本地 `strip_ansi`，10 个消费者改 `crate::common::text::strip_ansi`。
3. `git/services/commit/prompt.rs` 删除本地实现，改调 canonical。
4. `dap/attempts/providers/rust.rs` 删除本地实现，保留其**域特有**的 `去 \r + trim` 为薄包装：
   `fn ansi_line(line: &str) -> String { strip_ansi(line).replace('\r', "").trim().to_string() }`。
   包装留在 dap 域内 —— 「聊天行清洗」是该域的语义，不是通用原语。
5. `conversation/text.rs::truncate` 复用 `common::text::char_prefix`（消除 UTF-8 边界逻辑的第二份实现）。

### 兼容性

这是**行为超集**：只在输入含 CSI 私有模式时输出不同（少留控制字符）。聊天/提交信息/日志里出现
`\x1b[?25l` 时，旧行为是「漏清洗」，新行为是「清洗掉」。这不是功能变更，是修复。
若现有测试断言了旧行为，以测试为准重新评估。

### 验证

- `cargo test`（`common::text` 与 `conversation` 均有单测）
- 新增测试：`\x1b[?25l`、`\x1b[1;31m`、无 ESC、含 UTF-8 多字节字符

## 5. B4：`library/skill/commands.rs` 命令层瘦身

### 现状

- 3195 行净生产码，**56 个 `#[tauri::command]`**，20 个业务 helper。
- 违反**红线 6**：命令层平铺了扫描 / 同步 / 部署 / 相对路径推导等业务逻辑。

### 目标边界

```
commands.rs   ← 只做：参数接收 → 校验 → 取 State → 调 service → map_err
service.rs    ← 业务编排：扫描、同步、部署、目标解析
paths.rs      ← 纯路径推导（相对路径 / 工具键 / 目录拼接）—— 可单测的纯函数
```

### 硬约束

- **56 个命令的签名、返回类型、`neko_invoke_handler!` 注册全部不变**（前端零感知）。
- 纯路径推导函数（`project_tool_key` / `agent_id_from_project_tool` /
  `relative_skills_from_agent_path` / `relative_skills_from_deploy` /
  `project_agent_skills_dir`）迁到 `paths.rs`，保持纯函数、可单测。
- 迁移时**不改逻辑**：逐函数原样搬移，只改可见性与导入路径。
- 若某条命令的现有实现内联了业务逻辑，本次**只做搬移**，不做行为重构。

### 为什么不是「按行数切」

迁出目标由**职责**决定（编排 / 路径推导 / 参数校验），不是为了把文件切成固定大小。
`paths.rs` 若最终只有 200 行，也独立成文件 —— 因为它是纯函数，测试成本与编排逻辑不同。

## 6. 删除重复的优先次序原则

本任务遵守的判据（供后续同类工作复用）：

1. **先看是不是平台适配器**：`platform/` 下同名的 N 份实现是**红线 10 的要求**，不是重复代码。
2. **再看行为是否等价**：等价 → 收敛；不等价 → 收敛到更完整的那个，并把差异显式化。
3. **最后才看行数**：行数不参与判据。

## 7. 建议后续（不在本任务）

- **Rust 文件规模 ratchet**：`tools/guards/checks/check_rust_file_size.py`，`max_lines=1000`，
  基线 = 当前 15 个净生产码 >1000 的文件（只许缩小）。需要同步 `ledger/gates.json` +
  CI job + `.github/BRANCH_PROTECTION.md`（`check_gate_topology` A1/A3 会校验三处一致）。
- **前端 store 规模盲区**：`src/shared/store/editorStore.ts` 1813 行既不在
  `check_component_size` 的 scope（只有 `components/` `hooks/`）内，也无独立额度。
- **4 个 god-object manager**：各自独立成任务，按域拆分。

---

## 8. 500 行红线（追加）

### 为什么先做门禁而不是先削文件

23,667 行的削减量、63 个文件、每个都需要领域知识 —— 一次性全削会得到不可审查的巨型 diff，
且违背本仓「按行数硬切」的既有教训（`lsp-domain.md:661`）。门禁是唯一能**永久生效**的治理：
它保证曲线拐头，而不是把问题推迟到下一次没有人守的门禁之外。

### 边界

| 项 | 决策 | 理由 |
| --- | --- | --- |
| 与 `check_component_size` 的关系 | 排除 `src/**/components/**`、`src/**/hooks/**` | 那两处已由 300 行管辖，避免两本基线重复记账 |
| 行数口径 | **净生产码**（Rust 减 `#[cfg(test)]` 块） | 「把内联测试搬去 `tests.rs`」不算瘦身；真正搬出才算 |
| `packages/` | 不在 scope | 根 AGENTS.md：该目录门禁豁免 |
| `#[cfg(not(test))]` | 计入生产码 | 它是条件编译，不是测试块 —— 有用例钉住 |
| 数据定义文件 | 计入 | 行数对 `types.*` 同样有信息量（`lsp/plugin/types.rs` 1019 行 = 33 个插件能力表） |
| 基线 | 64 个存量文件 | ratchet：只许缩小 |

### 已完成的第一个削减（接缝判据示范）

`src/shared/utils/shortcutRegistry.ts` **754 → 444**：

- 抽出 `shortcutActions.ts`（329 行）：`ShortcutCategory` / `ShortcutAction` /
  `SHORTCUT_CATEGORIES` / `SHORTCUT_ACTIONS` —— **纯数据**
- 留下按键编解码 / 事件匹配 / 冲突检测 —— **逻辑**
- 公开面零变更（`shortcutRegistry` 原样 re-export），13 个消费者未改一行
- 88 个相关单测通过

这不是「削到 500」，是「数据与算法分开」—— 恰好也让它落到 500 以下。

### 不该做的削减（反例）

`src/shared/utils/terminal.ts`（1005 行）：WebGL 生命周期（196–925 行）共享
`webglAddons` / `rendererMeta` 两个 `WeakMap` 与一批内部 helper。按行数切成
registry / lifecycle / visibility 会迫使这些内部状态导出，**耦合上升**。
正确做法是保留为一个内聚模块，或按「渲染器后端」（WebGL vs Canvas）重写 ——
后者是设计变更，不是搬家。

### 剩余 63 个的处置建议（按值排序，不按行数）

1. `agent/team/manager.rs`（2376）· `live_sessions/registry.rs`（1982）·
   `lsp/manager.rs`（2037）· `conversation/manager.rs`（1627）—— 4 个聚合根，各自独立成任务
2. `shared/store/editorStore.ts`（1813）—— 52 个 action 的 god-store；仓库已有
   `features/runner/store/debug/` 的 slice 工厂先例可复用，1529 行单测是安全网
3. `library/skill/commands.rs`（2114）—— 上一步已把 helper 外迁，剩余是 56 个命令体内的内联逻辑
4. 其余 ≤1600 的文件逐个按职责评估：能拆则拆，内聚的明确保留（如 `terminal.ts`）
