# 子任务 2：修复注释译文块导致的光标定位错乱

> 父任务：`12-24-comment-translation-headless-cursor`。与 `12-24-comment-translation-headless` 无代码依赖。

## Goal

消除 `below`（默认模式）译文块与 pending 占位插入后原文被劈行、多余空行、光标消失/跳动、点击落点与视觉不一致及流式视口跳动问题；同时改善 `inline` 模式的单行可读性与高度模型一致性。译文仍然只是装饰层，绝不修改文档字节与选区偏移。

## Requirements

- **R1 块挂点吸附行尾 + `side: 1`**：`below` 块装饰挂载位置必须吸附到文档真实行尾（`doc.lineAt(entry.to)` 的 `line.to`，并把输入 `entry.to` 钳制在 `[0, doc.length]` 内，防止编辑映射后落在行中间），且 `Decoration.widget` 传 `side: 1`（`WidgetAfter`），不得插在 `\n` 之前。
  - 效果要求：DOM 直接子节点呈 `LINE(原文完整行) | WIDGET | LINE(下一行)`，不出现 `LINE("前半") | WIDGET | LINE("后半")` 或只含换行符的空 `LINE("")`。
  - 光标在注释行尾 `entry.to` 处 `coordsAtPos(pos, 1)` 与 `coordsAtPos(pos, -1)` 非 null 且位于译文块上方（注释行）；下一行文本位置 `coordsAtPos` 位于译文块下方。
  - 覆盖 LF、CRLF、文件末行无换行（`entry.to === doc.length`）三种边界。
- **R2 块装饰无垂直 margin**：`.cm-comment-translation--below` 外层块根元素 `margin: 0`，上下间距改由内部容器承载（外层用 `padding` 包裹间距、内层容器承载背景色/左边框/圆角/内容 padding），保证外层元素 `getBoundingClientRect` 完整包含间距（CM `HeightMap` 测量不失真）。`PendingWidget('below')` 与 `BelowWidget` 使用一致的内外两层 DOM 结构。
  - 保留 `stylesWiring.test.ts` 断言的全部类名规则与现有测试查询选择器（`.cm-comment-translation--below`、`.cm-comment-translation__line`、`.cm-comment-translation__reason` 等）。
- **R3 高度模型与 `requestMeasure`**：
  - `BelowWidget` 实现 `estimatedHeight`（按文本行数估算，非默认 -1）与 `lineBreaks`（`行数 - 1`）；`PendingWidget`（`below` 变体）声明与骨架结构匹配的 `estimatedHeight`。
  - 译文 `entries` 更新时在 CodeMirror 侧统一触发 `view.requestMeasure()`（单点覆盖所有 `setCommentTranslations` 推送入口，无需在每个 dispatch 调用处手写）。
- **R4 inline 模式单行化**：`InlineWidget` 展示文本把连续换行/空白折叠为单个空格（`→ 单行预览`），完整原文仍保留在 `title`（悬停查看）或原行为不丢信息；避免 inline `<span>` 内出现未声明 `lineBreaks` 的换行。`HoverAnchorWidget` 不变。
- **R5 光标与文档不变性**：`setCommentTranslations` 推送（`pending` → `settled`）前后，`view.state.selection` 与文档字节 `view.state.doc.toString()` 保持不变（不新增改 selection 的 dispatch）。
- **R6 组件结构与测试纪律**：可将 widget 类抽到 `comment/commentWidgets.ts`（单一职责，`commentView.ts` 只管 field/plugin 装配），保留 `commentView.ts` 现有对外导出（含 `createBelowWidgetForTest` re-export）以免破坏既有引用；既有 `buildCommentDecorations` 纯规格接口与 `at` 语义测试不回归（行尾吸附可在块装饰 field 构建处或纯 helper 完成）。

## Acceptance Criteria

- [ ] 新增 jsdom 测试（真实 `EditorView` + `commentTranslationView()`）覆盖 LF / CRLF / 末行无换行三种文档：推送 `below` 译文后，DOM 中原文行文本完整未被劈开，译文块相邻无多余空 `.cm-line`（文档原有的末尾空行除外，断言时按预期 DOM 结构精确比对）；`coordsAtPos(entry.to, ±1)` 非 null。
- [ ] 新增测试断言 `setCommentTranslations`（含 `pending` → 多行 `settled` 连续替换）前后 `selection.main.head` 与文档字节不变。
- [ ] 单测断言 `BelowWidget` 的 `estimatedHeight` 随行数增长、`lineBreaks` 正确；`InlineWidget` 渲染文本不含 `\n` 且保留原文全文信息。
- [ ] 静态/单测断言 `.cm-comment-translation--below` 块根 CSS 规则不含非零 `margin`（如用 `margin: 0` 断言或静态读 CSS 检查 margin 声明）。
- [ ] 变异验证：把 `side: 1` 改回 `0`（或去掉行尾吸附）→ 新增光标/无空行测试必须变红。
- [ ] 既有 `commentView.test.ts`（含 chip 点击重试、`ignoreEvent`、四种模式、失败 chip 等）、`commentDecorations.test.ts`、`stylesWiring.test.ts`、编辑器相关测试全部通过；`pnpm check:quick` 通过。

## Out of Scope

- 不改变译文的显示位置产品定义（`below` 仍为注释组下方，不改插到代码块后或单独侧栏）。
- 不改动 `visibleRanges` 裁剪策略以外的编辑器视口虚拟化（`blockDecorationsField` 现有全量 StateField 装饰保持现状，避免超范围）。
- 不改变失败 chip 的点击重试语义（`ignoreEvent` 返回 `false` 的契约不动）。
