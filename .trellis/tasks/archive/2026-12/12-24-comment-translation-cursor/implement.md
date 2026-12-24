# Implement：修复注释译文块导致的光标定位错乱

## 前置阅读

- `src/AGENTS.md`（已读）与 `.trellis/spec/frontend/comment-translation.md` §5/§6（已读）。
- `src/features/editor/comment/commentView.ts`、`commentDecorations.ts`、`commentTranslations.ts`、`commentRetryBridge.ts`。
- `src/features/editor/comment/__tests__/commentView.test.ts`（重点看 `createBelowWidgetForTest` 直接断言、`.cm-comment-translation--below` 子节点/firstChild 断言、pending 与 chip 断言，决定内外两层 DOM 是否完全兼容现有断言）。
- `src/features/editor/comment/__tests__/stylesWiring.test.ts`（9 个类名选择器清单）。
- `src/styles/components/editor.css` 第 265–390 行注释译文样式段。

## 顺序（严格 TDD）

### Step 1：基线确认
- 跑 `pnpm vitest run src/features/editor/comment/__tests__/commentView.test.ts src/features/editor/comment/__tests__/commentDecorations.test.ts src/features/editor/comment/__tests__/stylesWiring.test.ts` 确认当前全绿。

### Step 2：Red — 光标稳定性与 DOM 结构测试
- 新增 `src/features/editor/comment/__tests__/commentCursorStability.test.ts`（按 design §3.1 写几何 stub）：
  - 覆盖 LF / CRLF / EOF 三种文档：`entry.to` 行尾光标的 `coordsAtPos(±1)` 非 null 且在 widget 上方、下一行光标在 widget 下方、DOM 无劈行与多余空 `.cm-line`；
  - 行中间 `entry.to` 吸附不劈行用例；
  - `setCommentTranslations`（pending → settled）前后 `selection` 与文档字节不变；
  - `vi.spyOn(view, 'requestMeasure')` 断言译文推送后触发 `requestMeasure`。
- 在 `commentDecorations.test.ts` 补 `blockWidgetAnchorAt` 纯函数测试（LF/CRLF/负值/超界/行中）。
- 在 `commentView.test.ts`（或新测试文件）补 `BelowWidget` `estimatedHeight`/`lineBreaks`、`InlineWidget` 单行化（无 `\n` 且 `title` 保留全文）断言。
- 在 `stylesWiring.test.ts` 补 `.cm-comment-translation--below` 块根 `margin: 0`（无垂直 margin）静态断言。
- 跑这些测试文件确认 **Red**（预期 `coordsAtPos` null / 有空 `.cm-line` / `blockWidgetAnchorAt` 不存在 / margin 断言失败）。

### Step 3：Green — 纯函数、widget 抽取与块挂点修复
1. `commentDecorations.ts` 实现 `blockWidgetAnchorAt`（+ `LineLookupDoc` 接口）→ 纯函数测试转绿。
2. 新建 `src/features/editor/comment/commentWidgets.ts`：
   - 从 `commentView.ts` 迁入 4 个 widget 类与 `createBelowWidgetForTest`、私有 chip helper；
   - 实现 `BelowWidget` `estimatedHeight`/`lineBreaks`、`PendingWidget` 高度估算（below 内外两层 `.cm-comment-translation__body` 结构）、`InlineWidget` 单行化显示 + 全文 `title`；
   - 导出 `commentView.ts` 装配所需的 decoration 构造函数（块 widget 在 `toDecoration` 传 `side: 1`）。
3. `commentView.ts` 改为从 `./commentWidgets` 导入并 `export { createBelowWidgetForTest } from './commentWidgets';`（若原文件有 `export type { ... }` 等公共导出保持不变）：
   - `buildBlockDecorationSet(doc, payload)` 对 `block-widget` spec 用 `blockWidgetAnchorAt(doc, spec.to)` 作为 range 位置（`at` 参数从 `spec.at` 改为吸附后的 `anchor`），`blockDecorationsField` 的 `create`/`update` 传 `state.doc` / `tr.state.doc`；
   - `commentDecorationsPlugin.update` 在 `before !== after` 时 `update.view.requestMeasure()`（可同时覆盖 `update.docChanged` 若未引起 `before !== after` 也不需要，block field 自 map）。
4. `src/styles/components/editor.css` 更新 `.cm-comment-translation--below`（`margin: 0 !important; padding: 2px 0 4px;` 去掉边框背景等视觉属性）与 `.cm-comment-translation__body`（承载原视觉样式）；保持 9 个 `stylesWiring` 类名规则存在。
5. 跑新增测试 + 既有 `commentView.test.ts` / `commentDecorations.test.ts` / `stylesWiring.test.ts` → 若既有测试对 DOM 结构有 `firstChild` 类假设受影响，优先调整 `__body` 结构兼容（不得削弱 chip 点击与译文行内容断言），全部转 **Green**。

### Step 4：变异验证与范围回归
- 按 design §3.2 做 4 项变异验证（改回 `side: 0`、去行尾吸附、删 `requestMeasure`、恢复 CSS 垂直 margin），逐项确认对应测试变红后恢复实现。
- 跑 `src/features/editor/comment` 全目录测试 + `useCommentTranslateActions` / `useCommentTranslateRestore` 相关测试（确认渲染结构与 pending 合并链路无回归）。

### Step 5：收尾门禁与 spec
- 跑一次 `pnpm check:quick`（必须全绿，含 `check_editor_perf_contracts` 无裸定时器、`stylesWiring` 等）。
- 更新 `.trellis/spec/frontend/comment-translation.md` §5「渐进翻译与加载态」/ 呈现段落与 §6 踩坑表：
  - 明确记录块级译文挂载契约「吸附 `doc.lineAt(entry.to).to` + `side: 1`（禁止 `side: 0` 插在 `\n` 前）」；
  - 记录块装饰禁垂直 margin（外层 `padding` 间距 + `__body` 内层视觉容器）、`estimatedHeight` 与 `commentDecorationsPlugin` 统一 `requestMeasure()` 契约；
  - 在踩坑表新增一行本次实证现象与根因（含 `coordsAtPos(entry.to, ±1) === null` 与空 `.cm-line`）。
- 报告验收结果，不主动提交业务代码（交主会话统一安排 bookkeeping / 由用户决定代码提交）。

## 风险与回滚

- **`PendingWidget` CSS `first-child` 选择器**：骨架 `span` 全部放在 `body` 内，`first-child`/`last-child` 相对 `body` 仍成立；若 `commentView.test.ts` 或 `editorWiring` 静态检查按父节点假设写死需同步核实（不放宽行为断言）。
- **inline `title` 与既有测试**：若 `commentView.test.ts` 断言 inline `title` 为空/特定值，先读断言再调整：将完整译文放到 `data-full-text` 或仅在无冲突时设 `title`——以不破坏既有明确契约为准，但单行化 `textContent` 是硬要求。
- **回滚**：改动只涉及 `commentDecorations.ts`、`commentView.ts`、新增 `commentWidgets.ts`、`editor.css` 对应样式段与测试文件，`git checkout` / 删新文件即可独立回滚。
