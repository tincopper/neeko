# 设计：接口与实现互跳 + 层级标识

## 1. 现状盘点（决定「改哪里」的代码事实）

| 事实 | 位置 | 对本设计的影响 |
| --- | --- | --- |
| `lsp_request` 是通用透传 | `src/features/lsp/api/lspApi.ts:46` | 通道不用新建；但**不能**用它做跳转（无 preauth 记账） |
| 跳转命令会记账 preauth | `src-tauri/src/lsp/commands.rs:604`、`lsp/preauth.rs` | 新增跳转命令必须复用这条记账路径（红线 8） |
| 客户端能力只声明 5 项 | `lsp/session/instance.rs:1033` | R1 的落点；红线 14 要求消费者同 diff |
| 服务器能力只缓存在后端 | `session/instance.rs:93`、`types.rs:80` | lens 门控需要新的只读出口 |
| 语言差异必须落插件字段 | `.trellis/spec/backend/lsp-domain.md`（红线 15） | 反向策略做成 `LspPlugin` 字段 |
| 跳转意图走 `NavigateGoal` 目标状态 | `.trellis/spec/frontend/navigation-goal.md`、`useLspNavigation.ts` | 新跳转必须复用 `navigateToLocation`，不新建通道 |
| `SymbolNavPalette` 已是 IDEA 式候选列表 | `src/features/symbol-nav/` | 多实现候选直接复用，不写第二个 picker |
| `flattenDocumentSymbols` 已消费 documentSymbol | `src/features/symbol-nav/documentSymbols.ts` | lens 的声明行枚举复用它，不新写解析 |
| Gutter 统一贡献框架，注释已预留 LSP Lens | `src/features/editor/gutter/contribution.ts:3` | lens 走 contribution，不改合并器 |
| 异步 overlay 模板（debounce → effect → field → marker，含陈旧丢弃） | `gutter/runContribution.ts` + `runLspOverlay.ts` | lens 的数据流照抄该形态 |
| 响应体 2 MiB 硬上限（红线 4） | `lsp/types.rs:66` | lens 只需要计数，展示侧截断；不新增大载荷 |

## 2. 分层与边界

```
┌─ Rust 后端（契约层） ────────────────────────────────────────────┐
│ capabilities.implementation 声明（+消费者同 diff）               │
│ lsp_server_capabilities（只读出口，供前端门控）                   │
│ lsp_go_to_implementation（复用 preauth 记账）                     │
│ LspPlugin::implementation_strategy（反向策略，数据不是分支）       │
└──────────────────────────────┬──────────────────────────────────┘
                               │ invoke
┌─ 前端 lsp 域（语义层） ────────┴──────────────────────────────────┐
│ useLspImplementation: 正向 / 反向 / 自身过滤 / 位置去重缓存        │
│ plugin strategy 经 extension_map 下发（与 request_timeout_ms 同路）│
└──────────────────────────────┬──────────────────────────────────┘
                               │ 纯数据 { role, targets, count }
┌─ 前端 editor 域（呈现层） ─────┴──────────────────────────────────┐
│ 命令 + 键位 → SymbolNavPalette / 直接跳转（NavigateGoal）          │
│ 光标行提示（状态栏）                                              │
│ gutter contribution 'lsp-hierarchy'（视口内声明行 + 批量查询）     │
└──────────────────────────────────────────────────────────────────┘
```

**防火墙**：`editor` 不直连 LSP transport；只消费 `lsp` 域导出的语义结果（与 `runContribution` 消费
`runner` 的 overlay provider 同构）。

## 3. 契约

### 3.1 后端命令

```rust
#[tauri::command]
pub async fn lsp_go_to_implementation(
    state: State<'_, AppStateWrapper>,
    project_path: String,
    language_id: String,
    uri: String,
    line: u32,
    character: u32,
) -> Result<LspDefinitionResult, AppError>;   // 与 definition 同返回形态
```

- 内部：`manager.request("textDocument/implementation", …)` → `UnifiedLocation` 归一 → **记账 preauth** →
  预加载首个目标内容（复用 `lsp_go_to_definition` 的 `file_content` 逻辑）。
- 记账函数改名：`record_definition_targets` → `record_navigation_targets`（语义泛化，唯一调用点多一个）。
  **不**把 `lsp_request` 纳入记账：那等于让任意方法都能授权任意 uri，授权面失控。

### 3.2 服务器能力出口

```ts
export function lspServerCapabilities(projectPath: string, languageId: string):
  Promise<{ implementation: boolean; typeHierarchy: boolean }>;
```

- 只回**布尔投影**，不回原始 JSON：前端只需要门控，原始 capabilities 会把后端实现细节泄进 UI 层
  （且是未归一化的 `true | {…}` 联合形态，消费侧必踩）。

### 3.3 语言策略（插件字段，红线 15）

```rust
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum ImplementationReverse {
    #[default]
    None,              // 不提供反向入口
    Implementation,    // 反向 implementation（gopls）
    ImplHeader,        // impl 头部 trait 名 + definition（rust-analyzer）
}
```

- 声明：`go.rs` → `Implementation`；`rust_lang.rs` → `ImplHeader`；其余默认 `None`。
- 下发：`registry.extension_map()` → `languageMap.applyBackendExtensionMap`（既有链路）。
- 消费：`useLspImplementation` 按策略选路径，**不写 `languageId === 'rust'`**。

### 3.4 语义结果（前端纯数据）

```ts
type HierarchyRole = 'interface' | 'implementation';

interface HierarchyTarget {
  uri: string;
  line: number;       // 0-based（与 LSP 对齐）
  character: number;
  preview: string;    // 目标行文本，候选列表展示用
}

interface HierarchyResult {
  role: HierarchyRole;
  targets: HierarchyTarget[];   // 已去重、已过滤自身
  truncated: boolean;           // 超过展示上限时为 true
}
```

- `role` 由**关系方向**决定而不是由语法猜测：正向查询命中即 `interface`（当前符号是接口侧），反向命中即
  `implementation`。
- `targets` 去重键 = `uri + line + character`；过滤自身 = 与请求位置完全相同则丢弃（RA 反向陷阱）。

## 4. 数据流

### 4.1 命令式（R3/R4，用户触发）

```
keydown(⌘⌥B / ⌘U)
  → 取光标位置 → useLspImplementation(role)
  → 正向：lsp_go_to_implementation
    反向：strategy 分派 → Implementation：同一命令
                          → ImplHeader：语法找 impl 头 trait 名 → lsp_go_to_definition
  → 过滤自身 / 去重
  → 0 个：静默（无提示，不打扰）
  → 1 个：navigateToLocation(...)  （NavigateGoal，含文件内容预加载）
  → N 个：useSymbolNavStore.openImplementations({ items, symbolHint })
```

### 4.2 被动式（R6 lens）

```
ViewPlugin(update 监听) → debounce 400ms（doc/viewport/selection 变化重置）
  → 服务器 quiescent？ 否 → 不发起（保留上次结果，图标维持不变）
  → 取视口内声明行：documentSymbol（复用 flattenDocumentSymbols，按 (uri, version) 缓存）
  → 逐行查询 implementation（并发 ≤4，latest-wins，签名校验：目标集合变了就丢弃结果）
  → setHierarchyOverlayEffect(Map<line, {role, count, targets}>)
  → gutter contribution 读 StateField → marker（⤓N / ⤒）
```

- 与 `runContribution` 的差别：run lens 只有 Rust 一个 provider 且按需（runnables 是服务器主动能力）；
  本 lens 对所有支持 `implementationProvider` 的语言开放，因此**必须**有「服务器未就绪不发起」门控。
- 缓存失效键含 `version`：编辑即失效，但滚动不变（滚动只改变查询行集合，行结果复用）。

## 5. 关键决策与替代方案

| 决策 | 替代方案 | 否决理由 |
| --- | --- | --- |
| 新命令 `lsp_go_to_implementation` | 前端直接用 `lsp_request` | 不记账 preauth，项目外目标静默失败（红线 8） |
| preauth 记账函数泛化命名 | 把 `lsp_request` 整体纳入记账 | 任意方法可授权任意 uri，授权面失控 |
| Rust 反向走 impl 头语法 + definition | 反向 `implementation` | 实测返回自身 → 假功能 |
| 反向策略做插件字段 | 前端按 `languageId` 分支 | 红线 15 |
| 能力出口只回布尔 | 回原始 capabilities JSON | 未归一化联合类型泄进 UI 层，消费侧必踩 |
| 多实现复用 `SymbolNavPalette` | 新写 picker | 重复实现键盘导航/模糊过滤，两个列表必然漂移 |
| lens 只查视口内声明 | 全文件预计算 | RA 冷启动 95–98s，全文件查询会变成请求风暴 |
| typeHierarchy 不全局声明 | 全局声明 + 运行时跳过 | 对 RA 是假声明（红线 14 反向违约） |

## 6. Gutter 共存契约（不回归断点 / 运行图标）

既有统一 gutter 是**单列多贡献**：断点（`breakpoint`）与运行图标（`run`）已共用一列，靠
`data-gutter-contribution` 显式命中路由，并有 `CONFLICT_WINNER = 'run'` 的同行互斥规则
（`gutter/registry.ts`）。新增层级图标必须落在这套契约里，**不得**改动命中路由与互斥规则。

五条不变量（违反即 Block）：

| # | 不变量 | 机制 |
| --- | --- | --- |
| G1 | 断点命中区不变 | 断点槽是独立 button（`data-gutter-contribution="breakpoint"`），层级图标渲染在**另一个子槽**，不覆盖其矩形 |
| G2 | 图标点击不切断点 | 层级图标显式命中 → 执行跳转并吞掉事件；列级 toggle 只在未命中时触发（既有语义） |
| G3 | 断点点击不触发跳转 | 断点槽 `stopPropagation`，层级 handler 只挂在自己的图标上 |
| G4 | 同行并存 | 层级图标**不参与** `CONFLICT_WINNER/LOSER`；run 与 breakpoint 的互斥规则原样保留，hierarchy 只追加片段 |
| G5 | 失效即消失 | 服务器不支持 / 未 `quiescent` / 设置关闭 → 不注册 contribution，gutter 与今天逐字一致 |

护栏测试（实现时必须有）：

- 同一行同时存在 breakpoint + hierarchy：两个元素都在 DOM 里，且 `markers()` 片段数 = 2。
- 点击层级图标后断点集合不变（`breakpoints.size` 前后相等）。
- 点击断点槽不产生任何 LSP 请求（`requestCount` 断言）。
- 既有 `CONFLICT_WINNER` 用例保持绿（run 行仍丢弃 breakpoint 片段）。
- `gutter/registry.ts` 的合并器与 `contribution.ts` 接口**不改**（OCP：新增贡献不动框架）。

## 7. 风险与缓解

| 风险 | 证据 | 缓解 |
| --- | --- | --- |
| RA 冷启动首次推断 95–98s | `lsp-domain.md` 实测 | lens 门控 `quiescent`；命令式请求不受影响（用户主动，超时预算已是 120s） |
| 请求风暴（滚动/编辑） | 25ms/次 × 20 行 × 每次滚动 | debounce + 行级缓存 + 签名校验 + 并发上限 |
| 假功能（RA 反向返回自身） | 实测 | 自身过滤 + `⤒` 只在策略非 `None` 时渲染 |
| 2 MiB 响应上限 | `lsp/types.rs:66` | 只消费计数与预览行；超限时后端报错，前端降级为「无图标」 |
| jdtls 虚拟 uri | `preauth.rs` 的 jdt 分支 | 复用既有 `lsp_read_preauthorized_jdt_file`，回归测试覆盖 |
| 键位冲突（`Ctrl+U` 在部分终端/输入框有含义） | 既有 `shortcutRegistry` 分层 | 只在 `.cm-editor` 内生效（`useCodeMirrorBinding`），不进全局 handler |

## 8. 分阶段交付（每阶段可独立验收、可回滚）

1. **P0 契约层**（后端，无 UI）：能力声明 + 能力出口 + 新命令 + 策略字段。可先合，用户无感知。
2. **P1 命令式导航**：`⌘⌥B` / `⌘U` + 候选列表 + 光标行提示。用户立刻可用，风险最低。
3. **P2 Gutter lens**：视口内声明行 + 批量查询 + 图标。设置项默认开，可关。
4. **P3（本期不做）** 层次视图：`typeHierarchy` 树，仅对自述支持的服务器。

回滚粒度：P0 的字段/命令是纯增量；P1 的键位在 registry 中可删除；P2 是独立 contribution，
移除注册即回退（不触碰合并器与既有 marker）。

## 9. 验收与护栏

- 后端：`lsp_go_to_implementation` 的 preauth 命中/未命中两条用例；`implementation_strategy` 的
  「自定义插件声明即生效」用例（红线 15 的既有护栏形态）。
- 前端纯函数：`filterSelfTargets` / `dedupeTargets` / `roleOf` 100% 覆盖。
- 前端交互：候选列表键盘导航、单目标直跳、0 目标静默、`⤒` 在 `None` 策略下不渲染。
- lens：`requestCount` 断言（同 version 只查一轮；滚动不重复；服务器未就绪零请求）。
- 仓库护栏：`check_version_consistency` 无关；`check_gate_topology` 不受影响；`pnpm check:quick` 绿。
