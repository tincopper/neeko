# 延后 IME 组字期语义查询和装饰刷新

## Goal

让依赖稳定文档的语义查询和重型编辑器派生工作在 IME composition 期间只保留必要的位置映射，并在最终提交后合并为一轮刷新，避免组字事务重复触发解析、LSP 查询、gutter marker 和 widget 重建。

## Scope

- 复用父任务与 `editor-ime-local-barrier` 提供的 composition gate；LSP 请求遵从 `editor-ime-lsp-barrier` 的底层同步契约。
- 将层级 lens、通用 debounced refresh、run/test marker 解析及经 profile 证明昂贵的 comment translation/diagnostics/gutter 投影接入 composition-aware 调度。
- 保持 StateField/RangeSet 的必要位置映射、诊断新鲜度、层级 lens doc generation/latest-wins、运行状态失效和现有扩展身份稳定契约。
- 不做无 profile 证据的全量 CodeMirror 扩展重写；若某消费者只有廉价 map 成本，保留现状并用测试记录其边界。

## Acceptance Criteria

- [x] composition 期间不启动新的 hierarchy `documentSymbol`/implementation 查询，不启动全量 run marker/语法解析；跨 debounce 窗口也不提前执行。
- [x] composition 事务期间目标 decorations/markers 只做正确的增量映射或合并 pending，不重复构建大量 DOM；组合结束后最终状态最多重建一轮。
- [x] 诊断、注释翻译、Git gutter、断点/运行标记和层级 overlay 的位置与失效语义不回归；已有扩展身份不会因 gate 运行态变化而触发无谓 reconfigure。
- [x] 非活动 tab、无 LSP 能力、只读/非 runnable 文件仍遵守原有零请求/零列门控。
- [x] 真实 `EditorView`/scheduler 测试能证明 composition 中请求数和重型构建计数为零，结束后使用最终文档并只运行一次；撤销实现门控时测试变红。

## Implementation notes（2026-12-12）

- `utils/debouncedRefresh.ts`：组字更新只记 pending（并取消未触发的旧重建），settle 后补排一次同样的防抖；消费者（run markers / 注释行）自动继承。
- `gutter/hierarchy/hierarchyLoader.ts`：组字期 `docGen` 仍自增（缓存正确性不变），但只记 `compositionPending`，不排期；settle 后补跑一轮，原有 latest-wins/签名/门控全部保留。
- `gutter/testStatusContribution.ts`：组字期不再每个事务 `invalidateFile`（避免 store 版本噪声导致 gutter 反复重建），settle 后失效一次。
- **未做**：统一 gutter / hierarchy gutter 的 `markers(view)` 缓存重构 —— 本地没有 macOS 实机 profile，按 PRD「无证据不扩大重构」保留现状；若实机 trace 显示其为热点，另起任务。
- 测试与变异：`utils/__tests__/debouncedRefresh.test.ts`、`gutter/__tests__/{testStatusContribution,hierarchyContribution}.test.ts` 新增组字用例；三处门控逐个变异为 `if (false)` 均变红。

## Dependency notes

- Depends on the local barrier's per-view gate. Any LSP-backed query must also obey `editor-ime-lsp-barrier`.
- Keep necessary field/range position mapping during composition; defer only expensive work and DOM projection. The profile determines which consumers need optimization.
- Do not rebuild every gutter/decoration implementation without evidence. Main-task integration verifies one settled refresh and no stale markers after composition.

