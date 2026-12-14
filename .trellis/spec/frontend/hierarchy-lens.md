# 层级标识（接口 ↔ 实现 lens）

> 适用：`src/features/editor/gutter/hierarchy/**`、`src/features/editor/store/hierarchyCursorStore.ts`、
> `src/features/status-bar/items/HierarchyCursorItem.tsx`。
> 任务源：`12-04-editor-interface-impl-nav`（P2 gutter lens + 1.4 光标行提示）。
> 语义层（查询 / 策略 / 自身过滤）在 `src/features/lsp/hierarchy/`，本文件只讲**呈现与调度**。

---

## 1. 分层（谁负责什么）

| 文件 | 职责 | 变更原因 |
| --- | --- | --- |
| `hierarchyPlan.ts` | 纯规划：符号 → 声明行、视口裁剪、上限、签名、有界并发 map | 查询策略 |
| `hierarchyOverlay.ts` | 覆盖状态（`StateEffect` / `StateField` / 唤醒 effect）+ 覆盖表构造 | 数据形状 |
| `hierarchyCaches.ts` | 两级缓存（符号单槽 / 行结果），**无 CodeMirror 依赖** | 缓存策略 |
| `hierarchyLoader.ts` | 调度器：debounce / 门控 / 并发 / 丢弃 / 派发 | 调度策略 |
| `hierarchyMarkers.ts` | 图标 DOM + 主题 | 外观 |
| `hierarchyLabels.ts` | `⤓N` / `⤒` 文案（**唯一实现**） | 文案 |
| `hierarchyContribution.ts` | 贡献（片段 / 命中 / `onClick`）+ `createHierarchyLens` 装配入口 | 路由 |
| `hierarchyCursorProjection.ts` | 光标行 → 提示投影（读同一份 overlay） | 1.4 投影 |
| `hierarchyReadiness.ts` | 两个就绪判据（能力探测 + 同键记忆 / quiescent + 边沿订阅） | 门控判据 |
| `useHierarchyLens.ts` | 装配 hook（装配门控 + 运行期门控接线 → 额外贡献 / 扩展） | 装配 |
| `useHierarchyActivation.ts` | 激活通道（0/1/N 分流执行器 + store 登记 + 活动态边沿） | 点击意图 |

**依赖单向**：plan / overlay / labels / caches 是叶子；loader 依赖 overlay + plan + caches；
contribution 依赖 loader + markers + overlay；两个 hook 依赖全部，彼此不互相 import
（`activate` 由激活通道产出、由装配层注入 lens）。禁止反向（loader 不得 import contribution）。

**装配边界**：`useUnifiedGutter`（统一 gutter 装配函数）**不认识**本目录 —— 它只接收
`extraContributions` / `extraExtensions`；把 lens 接进去的地方只能是组合根 `FileEditor`。

## 2. Gutter 共存契约（G1–G5，违反即 Block）

既有统一 gutter 是单列多贡献（`gutter/registry.ts`），层级图标是**新增贡献**，
**不得改动合并器与 `contribution.ts` 接口**（OCP）。

| # | 不变量 | 机制 | 护栏用例 |
| --- | --- | --- | --- |
| G1 | 断点命中区不变 | 层级片段是**另一个子元素**（`data-gutter-contribution="lsp-hierarchy"`，priority 40 最右），不覆盖断点矩形 | `should_keep_both_fragments_on_the_same_line` |
| G2 | 点图标不切断点 | `onClick` 返回 `true` → 列级 toggle 不执行 | `should_activate_hierarchy_and_keep_breakpoints_unchanged`（断言 `breakpointField` 前后逐字相等） |
| G3 | 点断点不触发跳转 | 断点片段无 `onClick` → 冒泡到列级；层级 handler 只挂自己的片段 | `should_toggle_breakpoint_without_activating_hierarchy` |
| G4 | 同行并存 / 不参与互斥 | 层级 id 既不是 `CONFLICT_WINNER` 也不是 `LOSER`；run↔breakpoint 规则原样保留 | `should_not_participate_in_conflict_winner_loser` + 既有 `should_render_only_play_when_breakpoint_set_on_test_line` |
| G5 | 失效即消失 | 门控不成立 → **不注册 contribution**（不是注册了画空） | `should_render_only_breakpoint_when_contribution_absent` / `should_hide_icons_in_readonly_tabs` / `useHierarchyLens.test.ts` 的装配门控用例 |

**回滚粒度**：`FileEditor` 不再把 lens 的产物传给 `useUnifiedGutter` 的
`extraContributions` / `extraExtensions` 即回到零图标，不触碰合并器。

**装配层中性**：`useUnifiedGutter` 只认「额外贡献 / 额外扩展」两个列表，**不认识**任何
具体贡献（不 import hierarchy 模块、不做门控判断）；认识 lens 的地方只能是组合根
（`FileEditor`）与 lens 自己的 hook。

## 3. 调度契约（2.2）

```
ViewPlugin(update) → debounce 400ms（doc / viewport / selection 变化、或唤醒 effect 重置）
  → 运行期门控（非活动 tab / 未 quiescent → 本轮不发，**连 documentSymbol 都不取**；保留上次结果）
  → documentSymbol（按**文档代**缓存）→ 声明行（kind ∈ 5/6/9/11/12/23）
  → 视口内裁剪 + 单轮上限 40 行
  → 逐行：正向 implementation →（为空且 canReverse）反向
  → 行级缓存（键 = docGen|line|character，值是**在途 promise**）
  → 并发 ≤4 → latest-wins（runId）+ 文档代 + 目标集合签名三重校验
  → setHierarchyOverlayEffect（整批替换）
```

必须保持的四条：

1. **门控分两档，运行期判据不得进装配依赖**：`quiescent`（`readLspQuiescent`）与
   `isActive`（活动 tab）都是运行期判据 —— 前者在 indexing 期间高频翻转，后者每次切 tab
   就变；接进依赖会让整个扩展世界 reconfigure（丢 lint 惰性扩展，见
   `quality-guidelines.md` 禁止模式 10）。装配层只放稳定输入（设置 / 可编辑 / uri /
   语言 id / 服务器自述能力）。`isActive` 由 `useHierarchyLens` 转成 ref 传给投影与
   loader config（`config.isActive()`），翻转不重建扩展。
2. **陈旧结果必须整批作废**：文档代变了（编辑）⇒ 行号键已失效；签名变了（滚动 / 折叠）
   ⇒ 结果画到看不见的行上。只做 `runId` 不够 —— 单行查询在途时 `runId` 不变。
3. **符号缓存是每视图一份**，键 = 文档代：文件级共享会让两个编辑器在同一代上互串符号表。
4. **两个「补跑」入口，都是边沿触发**：`subscribeQuiescent`（变静默，只在 false→true
   通知）与 `wakeHierarchyLensEffect`（切回活动 tab，由 `useHierarchyActivation` 派发）。
   冷启动期间打开的文件 / 非活动期间切回的文件一轮都没跑过（零请求是硬要求），无这两条
   通知则图标要等用户下一次滚动或编辑才出现。

**请求数断言**（`hierarchyContribution.test.ts`）：未就绪零请求（含符号）/ **非活动 tab
零请求** / 同代滚动与选区变化不重复请求 / **唤醒 effect 补跑一轮** / 编辑后重新取符号与
行结果 / 并发 ≤ `HIERARCHY_LENS_CONCURRENCY` / 编辑后旧结果不写回 / 正向命中不查反向 /
无反向入口零反向请求 / 点断点槽零 LSP 请求。

### 3.1 查询必须走**无副作用**的后台通道（勿回退）

lens 用 `useLspImplementation.findBackground`（通用 `lspRequest`），**不得**用
`findImplementations` / `findSuper`（跳转命令 `lsp_go_to_implementation` /
`lsp_go_to_definition`）：后者每次调用都在后端 `record_navigation_targets` **记账 preauth**
并**预读首目标内容**（每行最多读盘 512KB），且会冲刷 64 条 preauth FIFO —— 滚动一轮几十行
就是几十次读盘，还可能让候选列表里已授权的项目外目标在点击前失效。lens 只需要计数。

反向决策（method + 请求位置）只有一份实现：`lsp/hierarchy/reverseQuery.ts`
（`planReverseQuery`），`findSuper` / `findBackground` / `canReverse` 共用 ——
两处 switch 漂移的症状是「gutter 有 `⤒`、按键却没目标」。

### 3.2 行级缓存按**文档代**（不是 3s TTL）

`hierarchyCache`（`lsp/hierarchy/hierarchyCache.ts`）的 key 不含文档版本、只有 3s TTL：
后台逐行查询复用它会在编辑后 3 秒内返回陈旧结果（假图标），而滚动停顿超过 TTL 又会整轮
重查。调度器因此自持 `Map<docGen|line|character, Promise<HierarchyResult|null>>`：

- 键含文档代 ⇒ 旧代条目**永不会被命中**（正确性）；
- `docChanged` 时 `retain(docGen)` 只负责**回收内存**（否则每代结果累积到上限）；
- 缓存 **promise** 而不是结果 ⇒ 同代内两轮 run 交叠时共享同一次往返；失败删条目以便重试。

两级缓存（符号单槽 + 行结果）都在 `gutter/hierarchy/hierarchyCaches.ts` 的
`DocumentSymbolCache` / `LineResultCache` 里，**不依赖 CodeMirror** —— 失效 / 复用 /
在途合并由 `hierarchyCaches.test.ts` 直接 new 出来钉死，loader 只剩调度。


## 4. 反向与自身过滤（勿回退）

- 反向策略是**插件数据**（`LspPlugin::implementation_reverse` → `lspImplementationReverse`），
  通用模块禁止 `languageId === 'rust'` 分支（红线 15）。
- `⤒` 只在 `canReverse()` 为真时查询与渲染；`none` 策略**一次请求都不发**（不显示一个点了
  没反应的按钮）。
- rust-analyzer 反向 `implementation` **返回自身**：过滤在 `lsp/hierarchy/relations.ts`
  （`filterSelfTargets`，唯一实现），呈现层不得自己再比一遍。

## 5. 光标行提示（1.4）与计数一致性

- 数据来自 `hierarchyOverlayField` 的**按光标行投影**（`hierarchyCursorProjection`），
  **零额外请求**；写入 `editor/store/hierarchyCursorStore`（editor 域公开读面，跨 feature
  只允许导 `store/`）。
- **状态按编辑器归属，归属键 = file tab 的 `tab.id`**（opaque 稳定实例 id，`createFileTabId()`
  唯一铸造点）：`FileViewer` 保留所有 file tab 的编辑器（非活动 tab 只是 `display:none`），
  它们照样收 dispatch。这是 **view 实例键**，不是文件身份（文件身份见 `FileRef`）；
  不要再用 workspace `tabKey`（同一项目的每个文件 tab 都共享它，按它归属等于没归属），
  也不要再叠 `tabKey|` 前缀（那只是给同一个身份造第二个名字）。
  **tab.id 不编码路径**：文件 Rename 只迁移 `FileRef` 资源地址，投影键因此天然稳定
  （详见 `state-management.md`「文件 Rename 与稳定 tab 实例」）。
  写入规则：
  - `setEntry(key, entry)` 覆盖（写条目即认领）；
  - `setActivate(key, fn)` / `clear(key)` **只在 `state.projectionKey === key` 时改投影**
    （执行器另按 key 登记在模块旁表里，见下）；
  - 投影在 `isActive()` 为假时**不发布**，并顺带 `clear(key)`（撤回自己被切走后遗留的条目）。
- 执行器为什么另有登记表：条目由投影在 CodeMirror 更新里写、执行器由装配层在 React effect
  里写，两者时序不确定（扩展重建 / StrictMode 双挂载 / tab 切换）。只按「当前持有者」写
  执行器会让先发布条目、后注册执行器的那一半永久丢失点击能力。护栏：
  `hierarchyCursorProjection.test.ts` 的「两个编辑器交替发布」「关闭非活动 tab 不清活动条目」
  「同 workspace 两个文件 tab 不串扰」。
- `⤓N` 与状态栏提示共用 `hierarchyLabels.hierarchyGlyph` / `hierarchyTitle` —— **唯一实现**。
  两处各拼一份字符串，1.4 的验收点（「提示计数与图标一致」）就会在改一处时静默失效。
- 无条目 → 状态栏项 `return null`（不渲染空壳）；视图销毁 / 门控关闭 → 清投影。
- 点击提示与点图标走**同一条**分流（`dispatchHierarchyResult`，0 静默 / 1 直跳 / N 列表）；
  候选列表经 `useImplementationsOpener` 装配（与键位同一个注入点，避免「只有一个入口注入
  navigate」）。

## 列的装配位置（行号右侧，2026-12-05 定案）

层级 lane 是**独立 gutter 列**，装配位置在**行号右侧**（`useEditorExtensions.postLineNumberExt`），
不是断点列那一侧：断点/运行图标在行号左，层级标记在行号右 —— 两者既不同列，也不会在
同一行争横向空间。IDEA 的 Implementations 列也在行号右侧。

顺序契约（`useEditorExtensions` 硬编码）：`Git 变更条 → 统一 gutter（断点/运行）→ 行号 →
层级列 → 折叠列 → 其余`。要换位置只能改这一处，不要在 gutter 扩展里自己决定出现在哪一侧。

### 列显隐：文件级粘性（2026-12-05 用户反馈）

「文件里根本没有 Implementation/Overriding 也恒占 20px」→ 现在**无条目时整列收起**。
判据是 `hierarchySeenField`（`hierarchyOverlay.ts`）语义：**本视图曾经**出现过层级条目。

- 为什么不用 `overlay.size > 0`：overlay 是**视口级**的（`linesInViewport`）。按当前视口
  有没有决定列宽，用户滚过无层级区域时正文会左右跳 20px —— 正是固定 20px 当初要避免的事。
  粘性 = 一旦出现就保留（滚出视口、编辑清空 overlay 都不收回），只在**视图重建**时重来
  （宿主 `key={tab.id}`，换 tab / 换文件 = 新 `EditorState`）。
- 落地方式：`EditorView.editorAttributes.compute([hierarchySeenField])` 在**编辑器根节点**
  挂 `cm-hierarchy-column-hidden`，主题规则 `&.cm-hierarchy-column-hidden .cm-hierarchy-gutter`
  → `display:none`。不用 ViewPlugin 去 `querySelector` 改 gutter DOM（要赌插件顺序与
  gutter 元素已渲染）。
- 只读 tab 恒隐：`editable === false` 时 `markers` 返回空，于是这一列对它是纯留白。
- 代价（已知的、可接受的）：文件首次查到条目的那一瞬，正文会左/右移 20px（一次性）。
- 护栏：`hierarchyContribution.test.ts` 的「列显隐（文件级粘性）」四个用例 + 一条
  「隐藏类 → `display:none` 规则存在」的样式断言（jsdom 不做完整层叠，只钉规则与类）。

## 已知局限：无反向策略的语言只有「接口侧」语义

角色判据是「`SymbolKind.Interface` → 接口侧（↓），其余先问反向」。对**没有反向通道**的
语言（`implementationReverse = none`：TS / Java / Python…）退化为「只看正向」：
若某个 class 行的正向查询命中（子类 / 实现者），它会被标成接口侧（↓），而它其实是实现方。

这不是缺陷：没有反向通道时客户端拿不到「它实现了谁」，任何箭头都只是猜测。
将来若要修，唯一正确方向是给该语言的插件补 `implementation_reverse` 策略，
而不是在前端按语言名加分支（红线 15）。

## 能力投影的入参形状（2026-12-05 事故）

`LspSession.server_capabilities` 存的是 **完整 initialize 结果**
（`parse_initialize_response` 返回 `resp.result`，形如 `{ capabilities: {…}, serverInfo }`），
不是它的 `capabilities` 字段。投影必须**下钻一层**再找 `implementationProvider` ——
只在顶层找会恒判 `false`，lens 因此永远不注册，而日志里连 `documentSymbol` 都不会出现
（与「查询没命中」在 UI 上不可区分）。

**桩 session 必须用真实形态**：单测若直接塞 `{ implementationProvider: true }`，
正好绕开这一层，测试全绿但线上全黑。

## 6. 常见坑

1. **装配 hook 的返回值必须 memo 化**：`useHierarchyLens` 的 `extraContributions` /
   `extraExtensions` 进入 `useUnifiedGutter` 的 memo 依赖 → CM `extensions`；每次渲染新建
   数组 = 每帧 reconfigure。护栏：`重复渲染返回同一个装配对象`。
2. **`react-hooks/refs`**：装配门控是渲染期判据，只能读 `useLspClient` 的 `lspLanguageId`
   **state**，不能读 `lspLanguageIdRef`（ref 给晚绑定回调）。两者都要传。
3. **同一 field extension 可在多处 include（CM 按身份去重），但「声明」只有一处**：
   `StateField.define` 只允许在 `hierarchyOverlay.ts` 出现一次；`hierarchyOverlayField` 由
   `createHierarchyLens` 单点挂载，`hierarchyCursorProjection({ projectionKey, isActive })`
   读同一 field 但**不**再声明它（include 同一个 field 实例是安全的，再造一个
   `StateField.define` 就是两份互不相干的状态）。
4. **docChanged 清空 overlay**：行号是覆盖表的键，编辑后保留旧表就是在错误的行上画图标。
5. 测试里注入覆盖结果必须在 `drawGutter()`（一次 doc change）**之后** —— 否则会被失效语义清掉。
6. **能力探测有两层键，缺一层就会白发请求**：装配 hook 内按 `projectPath|languageId` 记
   `{key, supported}`（切换项目/语言时立即回到未知，不沿用上一会话的 `true`），
   `hierarchyReadiness.probeImplementationSupport` 另按
   `projectPath|languageId|sessionStatus` 做**模块级同键记忆**（每个 file tab 一次 IPC 而不是
   一次探测；会话状态变化 = 新键 ⇒ 自动重探，不需要失效钩子；上限 32 FIFO，失败不缓存）。
7. **后台查询不经 `hierarchyCache`**：那个 3s TTL 缓存归**跳转通道**（键位连按两次）。lens 的
   行级缓存按文档代自持（§3.2）—— 两套缓存混用会得到「编辑后 3 秒内的假图标」。
8. **列显隐用粘性 `seen`，不要用 `overlay.size`**：overlay 视口级、`docChanged` 即清空，
   拿它控制列宽 = 滚动与打字时正文反复横跳。新增「显示条件」时先问「它会不会随滚动/
   光标变化」—— 会，就必须走粘性状态或干脆进装配门控。
