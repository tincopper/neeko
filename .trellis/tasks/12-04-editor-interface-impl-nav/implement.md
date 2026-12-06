# 实施计划：接口与实现互跳 + 层级标识

> TDD：每个步骤先写失败测试（Red）→ 最小实现（Green）→ 再重构。
> 收尾只跑一次 `pnpm check:quick`；开发中的红绿反馈用单测命令（观察，不是门禁）。

## P0 契约层（后端，用户无感知，可独立合入）

- [x] **0.1 能力声明 + 消费者骨架**
  - `src-tauri/src/lsp/session/instance.rs`：`build_client_capabilities()` 增
    `"implementation": { "linkSupport": true }`。
  - 同 diff 给出消费点：`src/features/lsp/api/lspApi.ts` 的 `lspGoToImplementation`（可先只建函数 + 类型）。
  - 测试：`lsp/session/instance.rs` 既有 capabilities 用例扩展断言。
  - 验证：`cargo test --manifest-path src-tauri/Cargo.toml capabilities`

- [x] **0.2 服务器能力只读出口**
  - 后端：`lsp_server_capabilities` 命令（布尔投影 `{ implementation, typeHierarchy }`），
    读 `session.server_capabilities`；无会话时返回 `{ false, false }` 而不是报错。
  - 前端：`lspApi.ts` 加 `lspServerCapabilities`。
  - 测试：后端单测（`implementationProvider: true` / `{…}` 对象形态 / 缺失三态）。
  - 验证：`cargo test --manifest-path src-tauri/Cargo.toml server_capabilities`

- [x] **0.3 跳转命令 + preauth 记账泛化**
  - `record_definition_targets` → `record_navigation_targets`（改调用点，不改语义）。
  - 新增 `lsp_go_to_implementation`：请求 → `UnifiedLocation` → 记账 → 预加载首个目标内容。
  - 测试：命中授权可读、未命中拒绝、jdt 分支不回归。
  - 验证：`cargo test --manifest-path src-tauri/Cargo.toml implementation`

- [x] **0.4 反向策略字段（红线 15）**
  - `LspPlugin` 增 `implementation_reverse: ImplementationReverse`（默认 `None`）。
  - `go.rs` → `Implementation`；`rust_lang.rs` → `ImplHeader`。
  - 下发：`registry.extension_map()` 增字段；`languageMap.ts` 解析。
  - 测试：`custom_plugin_strategy_is_data_not_code`（仿 `custom_plugin_suppression_is_data_not_code`）。
  - 验证：`cargo test --manifest-path src-tauri/Cargo.toml implementation_reverse`

## P1 命令式导航（用户立刻可用）

- [x] **1.1 语义层纯函数**
  - `src/features/lsp/hierarchy/relations.ts`：`filterSelfTargets` / `dedupeTargets` / `roleOf` /
    `toTargets(locations, docText)`（预览行提取）。
  - **复用共用解析器**（已抽出）：`src/features/lsp/utils/location.ts` 的
    `toLspLocations`（全部，保序跳过畸形）/ `firstLspLocation`（单个跳转）/
    `toLspLocation`（单条）。`useLspDefinition` 已改用它；本步骤**不得**再写一份
    `targetUri` 分支（取舍必须一致：优先 `targetSelectionRange`）。
  - 测试：自身过滤（RA 陷阱）、去重、空结果、超长预览截断。100% 覆盖。

- [x] **1.2 `useLspImplementation`**
  - 正向：`lspGoToImplementation`；反向：按 `implementationReverse` 分派（`Implementation` / `ImplHeader`）。
  - `ImplHeader`：从 CodeMirror 语法树向上找 `impl` 项 → 取 trait 名 range → `lspGoToDefinition`。
  - 同位置结果缓存（复用 `lspCache` 的 key 形态，避免重复请求）。
  - 测试：策略分派、`None` 策略返回空、缓存命中不二次请求。

- [x] **1.3 键位 + 命令 + 候选列表**
  - `shortcutRegistry`：`gotoImplementation`（`Ctrl+Alt+B`）、`gotoSuperMethod`（`Ctrl+U`）——
    注册表统一写 `Ctrl`，`toCodeMirrorKey` 映射成 `Mod`（macOS `⌘⌥B` / `⌘U`）。
  - `useLspNavigation.ts` 的 `lspKeymap` 增两条 run；0/1/N 目标三态分流（N → `SymbolNavPalette`）。
  - `symbolNavStore` 增 `openImplementations`（复用 `openFindUsages` 的 item 形态与 confirm 逻辑）。
  - 测试：键位注册生效、单目标直跳、多目标开列表、0 目标静默。
  - **键位必须能「让位」**：`Ctrl+U` 同时是 CM `defaultKeymap` 的 `undoSelection`。
    反向查询前用 `useLspImplementation.canReverse(line, character)` 做**同步**判据，
    无入口（策略 `none` / `implHeader` 但光标不在 impl 头）就 `return false` 让键回落；
    只有 `implementation` 策略（要问服务器）才保持占用。判据与 `Prec.high` 各有护栏测试。

- [x] **1.4 光标行提示（随 P2 交付）**
  - 状态栏/悬浮显示 `⤓ N implementations` / `⤒ Greeter`，复用 1.2 的结果（同位置不重复请求）。
  - **为什么延后**：R5 的「光标停在声明行时显示」只有做成「光标空闲触发查询」才有意义，
    那是每停靠一次 1–2 个 LSP 请求的新管线 —— 正是 design §7 点名的请求风暴面（jdtls 冷启动 /
    RA 首次推断 95–98s），且必须与 P2 lens 共用同一套 `quiescent` 门控与调度器。
    先做一份窄版等于分叉，且提示只在刚按完键时出现（单目标已跳走、多目标已遮屏）= 假功能。
  - P2 开工时：复用 `hierarchyCache`（键扩 `uri+version`）+ 会话就绪门控，与 `⤓N` 同源。

- [x] **1.5 文档**
  - `docs/keyboard-shortcuts.md` 增两行；README 不加表（`check_readme_claims` C4）。

## P2 Gutter lens（可关闭，独立回滚）

- [x] **2.1 覆盖状态 + 贡献（含共存约束）**
  - `src/features/editor/gutter/hierarchy/`：`hierarchyOverlay.ts`（StateEffect/StateField）、
    `hierarchyMarkers.ts`（图标）、`hierarchyContribution.ts`（注册 + 异步 loader）。
  - **不改** `gutter/registry.ts` 的合并器与 `contribution.ts` 接口（OCP）：层级图标是新增
    contribution，与断点/运行图标并存，不参与 `CONFLICT_WINNER/LOSER`。
  - 渲染形态：断点槽与图标槽**物理分离**（图标不覆盖断点命中矩形），点击图标吞事件。
  - 测试（design.md §6 G1–G5）：同行 breakpoint + hierarchy 都在；点图标断点集合不变；
    点断点零 LSP 请求；既有 `CONFLICT_WINNER` 用例保持绿；marker 渲染/稳定序/payload 值比较。

- [x] **2.2 查询调度**
  - 视口内声明行：`flattenDocumentSymbols`（按 `(uri, version)` 缓存）过滤 method/function/trait/interface/struct。
  - 调度：debounce 400ms、并发 ≤4、latest-wins、目标集合签名校验、`quiescent` 门控。
  - 测试：同 version 一轮、滚动不重复、未就绪零请求、并发不超限（计数断言）。

- [x] **2.3 设置项**
  - 编辑器设置新增 `lspHierarchyGutter`（默认 `true`），关闭即不注册 contribution。

## P3 层次视图（本期不做，仅记录契约）

- 侧栏 Supertypes/Subtypes 树，仅当 `typeHierarchy: true` 时可用；`textDocument/prepareTypeHierarchy` +
  `typeHierarchy/supertypes|subtypes`。

## 设备实测追加项（2026-12-05，超出原计划但必需）

原计划假设「契约通了 UI 就能用」，真机验证暴露了 4 个计划外缺陷，各自独立提交：

1. **能力投影形状错**（`fix(lsp): project navigation capabilities…`）：会话缓存的是完整
   initialize 结果，投影在顶层找 `implementationProvider` ⇒ 恒 false ⇒ lens 永不注册。
   测试夹具喂了内层形状，掩盖了它。
2. **Go 声明列是关键字**（`fix(editor): locate a declaration by its name…`）：gopls 的
   `SymbolInformation.range.start` 对方法是 `func` 关键字，查询报 `pos 0 is not in range`。
3. **角色判据错**（`fix(editor): decide the hierarchy role from the symbol kind`）：
   gopls 的 `implementation` 是双向的，「正向命中 = 接口侧」把实现方法画成向下箭头。
4. **断点搬进行号槽**（`fix(editor): draw breakpoints in the line-number slot`）：
   IDEA 形态；顺带发现「断点挂在标注列上 ⇒ 非 runnable 文件断点消失」。

教训：**桩数据必须用真实形状**（1 与 3 都是夹具/假设撒谎），**LSP 的对称性不可假设**（3）。

## P0 完成记录（2026-12-04）

- 落地：`lsp_go_to_implementation` / `lsp_server_capabilities` / `record_navigation_targets` /
  `ImplementationReverse`（go=`implementation`、rust=`implHeader`）+ 前端三条 API。
- 评审采纳的补强：跳转响应统一过红线 4 字节预算（`navigation_response` 单出口）、
  `lsp_read_preauthorized_file` 的授权+读取抽成可测函数并补「命中 → 可读」用例、
  删掉非规范键 `implementationsProvider` 别名、jdt 命令 doc 措辞同步。
- 验证：`cargo test --lib lsp` 345 passed；`pnpm check:quick` 27 护栏全绿。

## 验收清单（收尾一次跑完）

- [x] `pnpm check:quick` 绿（含新增护栏/单测）
- [x] `cargo test --manifest-path src-tauri/Cargo.toml` 相关模块绿
- [x] `docs/keyboard-shortcuts.md` 与 `shortcutRegistry` 一致
- [x] `.trellis/spec/backend/lsp-domain.md` 补「接口↔实现导航（实测口径）」；
      `.trellis/spec/frontend/hierarchy-lens.md` 记录调度/共存/列的装配位置与已知局限
- [x] 回滚点确认：P0 纯增量；P1 键位可删；P2 列可摘除（`breakpointLineNumberMarkers` 独立装配）
