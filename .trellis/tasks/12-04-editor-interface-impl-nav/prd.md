# 编辑器：接口与实现互跳 + 层级标识

## Goal

让编辑器具备 IDEA 级的「接口 ↔ 实现」可发现性与跳转能力：**接口/抽象方法上能看见有几个实现并直接跳过去，
实现方法上一键回到接口/trait 声明**。当前仓库里这条链路是「通道已通、消费为零」——
`textDocument/implementation` 在后端 singleflight 与前端文案表里都已被当作一等公民，但没有任何代码发起它。

## 背景（实测结论，决定设计形态）

本机 `gopls v0.23.0` / `rust-analyzer 1.99.0`（与 spec 记录的实测版本一致）探针结果：

| 探针 | gopls | rust-analyzer |
| --- | --- | --- |
| `implementation` @ 接口/trait 方法 | ✅ 实现方法位置 | ✅ impl 方法位置 |
| `implementation` @ 实现方法（反向） | ✅ 接口方法位置 | ❌ **返回自身** |
| `typeHierarchy` prepare/supertypes/subtypes | ✅ 完整 | ❌ `unknown request` |
| `implementation` @ trait/接口名 | subtypes 得 impl 块 | ✅ impl 块所在行 |
| 声明 / 不声明 `implementation` 能力 | 答案不变 | 答案不变 |
| 暖态单次 `implementation` | — | ~25ms（12 次 296ms） |

补充实测：Rust 反向的可行路径是 `definition` 打在 `impl Greeter for English` 的 **trait 名**上 → 精确命中
trait 声明；`hover` 不暴露 trait 名，不能当兜底。

## Requirements

### R1 客户端能力声明（红线 14）

- `build_client_capabilities()` 声明 `textDocument.implementation: { linkSupport: true }`，**同一 diff 内**
  给出消费者（R3/R4 的请求方）。缺失即「该声明却没声明」方向的违约。
- `typeHierarchy` **不全局声明**：rust-analyzer 不支持，全局声明就是假声明。层次视图（R8）是否可用
  一律以服务器自述 `capabilities.typeHierarchyProvider` 为准。
- 前端需要知道服务器能力（lens 门控依据）：把后端已缓存的 `server_capabilities` 暴露出来
  （扩 `LspSessionInfo` 或新增只读命令，二选一，见 `design.md`）。

### R2 跳转授权（红线 8）

- 新增 `lsp_go_to_implementation` 命令，与 `lsp_go_to_definition` 共用 preauth 记账路径，
  保证项目外实现目标（依赖源码 / `jdt://` 虚拟 uri）可读。
- **不得**让前端用通用 `lsp_request` 做跳转：那条路不记账，项目外目标会被路径校验静默拒绝。

### R3 正向：接口 → 实现

- 光标在接口/抽象方法上时，`Ctrl/Cmd+Alt+B` 列出实现；单实现直接跳，多实现进候选列表。
- 候选列表复用 `SymbolNavPalette`（`findUsages` 同款，含模糊过滤与键盘上下选择），标题区分
  `Implementations of greet`。列表项展示 `文件:行` 与目标行文本。

### R4 反向：实现 → 接口/trait

- `Ctrl+U`（macOS `⌘U`，IDEA 同键）从实现方法跳到其接口/trait 方法声明。
- **语言策略是插件数据（红线 15）**，不是 `language_id` 分支：
  - Go：`implementation` 反向（gopls 双向可用）
  - Rust：语法定位 `impl X for Y` 头部的 trait 名 → `definition`
  - 其余语言默认 `None`（不显示反向入口，而不是显示一个点了没反应的按钮）
- **必须过滤「结果包含请求位置自身」**：rust-analyzer 的反向返回自身，不过滤就是假功能。

### R5 光标行提示（低成本可发现性）—— 与 P2 同批交付

- 光标停在声明行时，状态栏显示 `⤓ 2 implementations` / `⤒ Greeter`（可点击），无关系时不显示。
- 与 R3/R4 共用同一份语义结果，不额外发请求（同位置去重）。
- **交付批次**：与 R6（gutter lens）同批 —— 「光标空闲触发查询」必须与 lens 共用同一套
  `quiescent` 门控与调度器，单独做一份窄版会分叉出第二条请求管线。P1 已交付 R3/R4/R7。

### R6 Gutter 层级图标（IDEA 招牌，可关闭）

- 新增 gutter contribution（id `lsp-hierarchy`）：接口/抽象方法行显示 `⤓N`，实现方法行显示 `⤒`。
- 数据来源：视口内声明行（复用 `flattenDocumentSymbols`）+ 每行一次 `implementation` 查询。
- 门控：服务器自述支持 + 服务器 `quiescent`（RA 冷启动首次推断实测 95–98s）+ 设置项开关（默认开）。
- **不得干扰断点/运行图标（硬约束）**：
  - 断点槽保持独立命中区，点击语义（toggle）与今天逐字一致；
  - 点击层级图标不冒泡到断点 toggle，点击断点不触发层级动作；
  - 同一行同时有断点与层级图标时**两者都可见**，互不覆盖、互不丢弃；
  - 既有 `CONFLICT_WINNER`（run 优先于 breakpoint）规则不变，层级图标不参与该规则；
  - 服务器不支持 / 未就绪 / 设置关闭时，gutter 行为与今天完全一致（零图标）。
- 性能：debounce 400ms、按 `(uri, version)` 缓存、并发 ≤4、陈旧结果丢弃、滚动不重复请求。

### R7 键位与文档

- `shortcutRegistry` 新增 `gotoImplementation`（`Ctrl+Alt+B`）与 `gotoSuperMethod`（`Ctrl+U`）。
  注册表统一写 `Ctrl`，由 `toCodeMirrorKey` 映射为 `Mod` —— macOS 上实际是 `⌘⌥B` / `⌘U`（IDEA 同键），
  Win/Linux 是 `Ctrl+Alt+B` / `Ctrl+U`。同步 `docs/keyboard-shortcuts.md`。
- README 不新增快捷键表（`check_readme_claims` C4 只允许链接）。

### R8 层次视图（本期不做，留契约）

`typeHierarchy` 侧栏树仅对自述支持的服务器开放；本期只记录契约，不实现 UI。

## Acceptance Criteria

- [ ] `build_client_capabilities()` 含 `implementation.linkSupport`，且存在真实消费者（rg 可验证）；
      `typeHierarchy` 未被全局声明。
- [ ] `lsp_go_to_implementation` 返回 `{ locations, fileContent }`，项目外目标可读；jdt 分支复用既有逻辑；
      单测覆盖「授权表未命中 → 拒绝」与「命中 → 可读」。
- [ ] 反向策略来自插件数据：自定义插件声明策略即生效（护栏测试），通用模块零语言名。
- [ ] 反向结果过滤自身：RA 场景（结果 = 请求位置）判为「无接口」，不弹列表、不显示 `⤒`。
- [ ] 多实现候选列表可键盘导航、可回车跳转、`Esc` 关闭；跳转走 `setNavigateGoal`（不新建导航通道）。
- [ ] （随 R6 交付）光标行提示与 `⤓N` 计数一致（同一份结果），无实现时不渲染。
- [ ] lens 在服务器未就绪时不发请求；同一 `(uri, version)` 只查一轮；滚动不产生重复请求（单测断言请求数）。
- [ ] `pnpm check:quick` 绿；`docs/keyboard-shortcuts.md` 与 `shortcutRegistry` 一致。

## Out of Scope

- R8 层次视图 UI（typeHierarchy 树 / 继承图）。
- Java 专属优化（jdtls 的 `jdt://` 目标已有 preauth 分支，本期只要求复用不回归）。
- references 面板改造、调用层级（call hierarchy）、依赖图。
- 语义高亮/内联提示（inlay hints）与本期无关的编辑器体验项。
