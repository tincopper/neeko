# Design：修复注释译文块导致的光标定位错乱

## 1. 根因实证（已用真实 `commentView` + `@codemirror/view` 6.43.11 探针复现）

### 1.1 `at = entry.to` + `side: 0`（默认）劈开行尾并制造幽灵空行

- `positionOfLines` 输出 `entry.to` 为组末行文本末尾（`\n` 之前）。`commentDecorations.ts` 对 `below` 设 `at = entry.to`；`commentView.ts` `toDecoration` 用 `Decoration.widget({ block: true })` 未传 `side`（默认 `0` → `BlockType.WidgetBefore`）。
- CM6 源码机制（`ContentBuilder.emit` + `TileBuilder`）：
  - `startSide <= 0`：`addBlockWidget` 直接把 widget 放到当前块位并 `endLine()` 关闭 `curLine`；随后 `span` 遍历到 `\n` 时执行 `addLineStartIfNotCovered`（新建空 `LineTile`）+ `addBreak()` → 形成一个只含 `\n` 的独立 `<div class="cm-line">`。
- 真实 `commentView` 探针实测（doc = `'// first group prose\nconst a = 1;\n...'`，`entry.to = 20 = line(1).to`）：
  - 翻译前 DOM：`LINE("// first group prose") | LINE("const a = 1;") | ...`
  - 当前翻译后 DOM：`LINE("// first group prose") | WIDGET | LINE("") | LINE("const a = 1;") | ...`（凭空多出 `LINE("")`）
  - 光标在 `head = 20`（`entry.to`）：`coordsAtPos(20, 1) === null`、`coordsAtPos(20, -1) === null` → `drawSelection` 拿不到矩形不画光标（光标消失）；`scrollIntoView` 失效；`posAtCoords` 在 widget 区域返回 `PosAssoc(block.from/block.to)`，点击落点错位；鼠标 DOM selection 经 `posFromDOM` 也落到该奇异点。
  - CRLF 与 EOF（无末尾 `\n`）同样复现 `coordsAtPos(entry.to, ±1) === null`。
  - 若 `entry.to` 经编辑 `mapPos` 后落在行中间，实测会把文本从单词中间劈开（`LINE("...pros") | WIDGET | LINE("e")`）。

### 1.2 已验证的修复形态（探针 LF / CRLF / EOF 全通过）

`pos = doc.lineAt(clamp(entry.to, 0, doc.length)).to` + `side: 1`（`startSide > 0` → `WidgetAfter`）：
- `ContentBuilder` 对 `startSide > 0` 会先 `addLineStartIfNotCovered` 让当前行完整闭合，再 `addBlockWidget`，`endLine()` 在当前行末尾补 `<br>`（BreakWidget）后 `addBreak()` 只把 `BreakAfter` 标到 widget 上，不产生新空行。
- 实测 LF / CRLF / EOF 的 DOM 全部干净：`LINE("// first group prose") | WIDGET | LINE("const a = 1;")`（EOF 时 `LINE(...) | WIDGET`）。
- `coordsAtPos(entry.to, +1)` 与 `coordsAtPos(entry.to, -1)` 均返回注释行坐标（在 widget **上方**），`coordsAtPos(line2 内位置, ±1)` 返回 widget **下方** 第二行坐标。

### 1.3 次要根因（高度模型与测量）

- CM `WidgetDecorationSpec.block` 类型注释明确两条规则：① block decorations should not have vertical margins；② 动态改变高度时应调 `requestMeasure`。
- 当前 `src/styles/components/editor.css:281` `.cm-comment-translation--below` 有 `margin: 2px 0 4px`；widget 未实现 `estimatedHeight`（默认 `-1` → `NodeBuilder` 按 `oracle.lineHeight` 单行估算）与 `lineBreaks`；推送 `setCommentTranslations` 后无人调 `view.requestMeasure()`。
- CM scroll-anchor（`view.measure` 中 `lineBlockAt(scrollAnchorPos).top` 差值补偿 `scrollTop`）在估算高度与实测高度不一致时产生错误的 `diff` → 流式翻译时视口/光标视觉跳动。

## 2. 模块与代码改动

### 2.1 文件分工（抽取 widget 到独立文件保持单一职责与文件规模）

现状 `src/features/editor/comment/`：
- `commentDecorations.ts`（75 行，纯规格）：新增纯函数 `blockWidgetAnchorAt`（node 环境可直接测）。
- 新增 `src/features/editor/comment/commentWidgets.ts`（widget DOM 与高度模型，纯渲染无 CM field 装配）：
  - 迁入 `TranslationWidget`（abstract）、`BelowWidget`、`InlineWidget`、`PendingWidget`、`HoverAnchorWidget` 及 `buildFailureChip` / `failureTitle`（或保留 helper 在本文件内）。
  - 导出供 `commentView.ts` 使用的 `toDecoration(spec: CommentDecoration, blockAt?: number): Decoration` 或各 widget 类 + `widgetDecorationFor(spec, at)`。
  - `commentView.ts` 保留 `export { createBelowWidgetForTest } from './commentWidgets';` 原样 re-export（签名与返回类型 `WidgetType` 不变），`commentView.test.ts` 等既有 import 零改动。
  - 注意：`markChipRetryable` 来自 `./commentRetryBridge`（既有 import 路径不变）。

#### `commentDecorations.ts` 新增纯函数（`Text` 结构化最小接口便于 node 测试）
```ts
export interface LineLookupDoc {
  readonly length: number;
  lineAt(pos: number): { readonly from: number; readonly to: number };
}

/** 块级译文的挂载锚点：吸附到 entry.to 所在行的真实行尾（避免插在 \n 之前或行中间劈行）。 */
export function blockWidgetAnchorAt(doc: LineLookupDoc, entryTo: number): number {
  const clamped = Math.max(0, Math.min(doc.length, Math.round(entryTo)));
  return doc.lineAt(clamped).to;
}
```
- `buildCommentDecorations` 保持原样（`at` 仍为 `entry.to`，`commentDecorations.test.ts` 现有断言不动）。
- 在 `commentDecorations.test.ts`（node 环境，可用简单 `Text.of([...])` 或直接手搓 `LineLookupDoc` 纯对象夹具）补 `blockWidgetAnchorAt` 单测：行内中间值吸附到该行 `to`、行尾 `to` 原样返回、超 `doc.length` 钳制到末行 `to`、负数钳到 0 所在行 `to`、CRLF 的 `line.to`（`\r` 前）。

#### `commentView.ts` 修改点
1. `blockDecorationsField`：
   - `create: (state) => Decoration.none`（保持 `() => Decoration.none` 即可）；
   - `update(deco, tr)`：
     - 遇 `setCommentTranslations` effect：`return buildBlockDecorationSet(tr.state.doc, effect.value);`
     - `if (tr.docChanged) return deco.map(tr.changes);` 保持（文档编辑时 CM 自带位置映射，行偏移随文档移动）。
   - `buildBlockDecorationSet(doc: LineLookupDoc, payload: CommentTranslationPayload)`：拿到 `specs`（过滤 `kind === 'block-widget'`）后构造 range 时 `at` 用 `blockWidgetAnchorAt(doc, spec.to)`（**用 `spec.to` 即 `entry.to`**——`spec.at` 也是 `entry.to`，统一用 `spec.to` 语义更清晰），且 `toDecoration` 对 `'block-widget'` 传 `side: 1`：
     `Decoration.widget({ widget, block: true, side: 1 }).range(anchor)`。
2. `commentDecorationsPlugin.update` 集中触发测量（覆盖所有 `setCommentTranslations` 推送，即便后续新调用方忘了 `requestMeasure` 也不会漏）：
   - `commentDecorationsPlugin` 是 ViewPlugin，会挂载在编辑器上（`commentTranslationView()` 自包含 `[field, blockField, plugin]`）；在其 `update(update: ViewUpdate)` 中，当 `before !== after`（payload 引用变化）或 `update.docChanged` 时调用 `update.view.requestMeasure()`。
   - 注意 CM 规范：在 `ViewPlugin.update` 中调用 `view.requestMeasure()` 是合法且推荐的（它只是把 measure 加入队列，不立即同步读布局）。不写 `setTimeout`（避免 `check_editor_perf_contracts` 裸定时器护栏）。
   - `blockDecorationsField` 的 decoration 在 `setCommentTranslations` 事务里更新，plugin 同一事务里 `before !== after` 成立 → 会触发一次 `requestMeasure()`。

### 2.2 Widget 与 DOM 结构（`commentWidgets.ts`）

1. 高度模型：
   - 基类 `TranslationWidget` 不强行加全局估算（不同 variant 行高不同）：
     - `BelowWidget`：`get lineBreaks(): number` 返回 `this.lineCount() - 1`（`lineCount()` = `reason ? 1 : max(1, text.split('\n').length)`）；`get estimatedHeight(): number` 返回 `this.lineCount() * 18 + 12`（约 0.92em 字号 × line-height + 内层 padding 的经验估值，CM 随后实测修正）。
     - `PendingWidget`：构造增加可选参数 `estimatedLines = 2`（`below` 默认 2，`inline` 为 1）；`below` 变体 `get estimatedHeight()` 返回 `estimatedLines * 18 + 12`，`get lineBreaks()` 返回 `0`（骨架是 CSS block 行不是文档换行，block widget 的 `lineBreaks` 主要供非 block 高度相关判定——`NodeBuilder` 对 `block: true` 只用 `estimatedHeight`，给 `lineBreaks` 0 不会误导文本行高）。
     - `InlineWidget`：文本在构造或 `toDOM` 前压平：定义纯函数 `flattenInlineText(text: string): string` = `text.replace(/\s+/g, ' ').trim()`（折叠连续换行/空白为单空格）；构造时把压平后的文本传入 `super({ ...fields, text: flattenInlineText(fields.text) })`？——**不行**：`fields.text` 还被 `title` 用于显示完整译文。做法：保留 `fields.text` 原文，新增私有 `displayText = flattenInlineText(this.fields.text)`；`toDOM` 中 `span.textContent = '→ ' + displayText`，`span.title = this.fields.text`（完整译文悬停可见，失败 reason 分支保持原 `⚠ ...` 与 title 逻辑不变——若原失败分支有 `title` 覆盖则保留原失败 title）。`lineBreaks` 返回 `0`、`estimatedHeight` 返回 `0`（单行 inline widget 高度等于所在行文本高，`NodeBuilder` 对非 block 且 `estimatedHeight < 5 && lineBreaks === 0` 不计入额外高度 → 行高保持普通文本行高，最稳！）。
     - `HoverAnchorWidget`：`lineBreaks` 0、`estimatedHeight` 0（默认即如此，不用写）。
2. DOM 内外两层（解决垂直 margin 高度模型失真）：
   - `BelowWidget.toDOM()`：
     - 外层 `wrapper`：`className = 'cm-comment-translation cm-comment-translation--below'`（与现状一致）。
     - 内层 `body`：`className = 'cm-comment-translation__body'`。
     - 失败分支：`body.appendChild(buildFailureChip(...))` 后 `wrapper.appendChild(body)`（注意：`commentView.test.ts` 可能 `dom.querySelector('.cm-comment-translation__reason')` 查找——`querySelector` 是后代查找不受包一层 `div` 影响；检查 `commentView.test.ts` 是否有直接子节点 `children` 或 `firstChild` 断言，若有需先看再决定：若断言 `wrapper.firstChild` 是 chip，可让 `body` 仅在非 reason 分支？不统一！先读 `commentView.test.ts` 1-70 与 150-230 确认断言形态，优先保持测试语义兼容）。
     - 正常分支：`for (const line of text.split('\n'))` 建 `div.cm-comment-translation__line` 放进 `body`，最后 `wrapper.appendChild(body)`。`dom.querySelectorAll('.cm-comment-translation__line')` 数量断言不变。
     - `ignoreEvent()` 保持 `false`（chip 点击重试契约不动）。
   - `PendingWidget('below').toDOM()`：同样建外层 `div.cm-comment-translation cm-comment-translation--below cm-comment-translation--pending` + 内层 `div.cm-comment-translation__body`，骨架 `span.cm-comment-translation__skeleton-line` 放进 `body`（骨架 CSS 选择器 `.cm-comment-translation--below .cm-comment-translation__skeleton-line` 是后代选择器仍命中；检查 `.cm-comment-translation--below .cm-comment-translation__skeleton-line:first-child` —— 因为骨架 span 都在 `body` 内，`first-child`/`last-child` 相对 `body` 依然成立！）。若现有 pending 测试只查 `.cm-comment-translation--pending .cm-comment-translation__skeleton-line` 计数则兼容（实现时跑测试确认）。
3. CSS（`src/styles/components/editor.css`）：
   - `.cm-editor .cm-comment-translation--below` 改为外层间距容器：
     - `margin: 0 !important;`（显式 0，满足不越 CM 垂直 margin 约束，且静态测试可断言）
     - `padding: 2px 0 4px;`（原 `margin: 2px 0 4px` 的上下间距移到这里，视觉节奏不变）
     - `background: transparent; border-left: 0;`（去掉外层边框和背景）
     - 保留 `box-sizing`、`color` 等；`padding-left/right` 移到 `__body` 避免双层叠加（外层只留 `padding: 2px 0 4px`）。
   - 新增 `.cm-editor .cm-comment-translation--below .cm-comment-translation__body`（或直接 `.cm-comment-translation__body`）承载原视觉样式：`padding: 3px 8px 3px 10px; border-left: 2px solid ...; border-radius: 0 3px 3px 0; background: ...; color: var(--text-secondary) !important; font-size: 0.92em;`。
   - `.cm-comment-translation__line` 的 `font-size` 继承自 `__body`（原来继承自 `--below`，`0.92em` 现在在 `__body` 上，`__line` 仍是 `1em` 相对 `__body` 不变 → 行高也一致）。
   - 注意 `.cm-editor .cm-comment-translation` 基础规则里的 `font-size` 未设置（继承编辑器字号），`__body` 设 `0.92em` 后 `__line` 继承 `0.92em` —— 与原来 `__line` 在 `--below`（`0.92em`）下的字号完全一致。
   - `stylesWiring.test.ts` 断言的 9 个类名选择器 token 全部保留（`--below`、`__line` 等规则均仍在）。

## 3. 测试计划与 jsdom 坐标 stub 方法

### 3.1 `commentView.test.ts` / 新测试文件 `commentCursorStability.test.ts`（jsdom）

新建 `src/features/editor/comment/__tests__/commentCursorStability.test.ts`（jsdom 环境，独立于 `commentView.test.ts` 避免单文件过大）：

1. 布局 stub（本探针已验证可行）：
   - jsdom 无真实排版，`Range.prototype.getBoundingClientRect` / `getClientRects` 返回空，会导致 `coordsAtPos` 对文本行也返回 null —— 测试里必须注入确定性的 DOM 几何 stub（按 `view.contentDOM.children` 的直接块子节点顺序分配 Y 带：文本 `.cm-line` 高 20px，译文 widget 按行数 × 20 + padding 高），并让 `Range.getBoundingClientRect` 返回所属直接子块对应的 band（含 `left` 按字符偏移）。调用 `view.requestMeasure()` 后 `view.coordsAtPos` 即可用。
   - 桩只提供**测量几何**，DOM 树结构（是否劈行、是否多空 `cm-line`）是 CM 真实构建的，不做桩 → 劈行与空行断言 100% 真实。
2. 用例矩阵（`it.each` 覆盖 LF / CRLF / EOF 三种 doc）：
   - 构造带多组注释的 doc（第 1 行注释 + 第 2 行代码，以及文件末行就是注释且无换行 EOF 场景）；
   - 挂载 `commentTranslationView()`，`EditorView.updateListener` 或事务检查记录所有 transaction，确保 `setCommentTranslations` 不改动 `doc` 和 `selection`；
   - 推送 `pending` entry → 断言：直接子节点序列里原文注释行文本完整、没有多出的空 `.cm-line` 夹在文本行与译文之间；再推送 settled 多行译文 → 同样断言；
   - 光标放在 `entry.to`（注释行尾）：`view.dispatch({ selection: { anchor: entry.to } })`，`view.coordsAtPos(entry.to, 1)` 与 `view.coordsAtPos(entry.to, -1)` 均非 null 且其 Y 中心位于 widget 顶边之上；光标放在下一行代码内 `pos`：`coordsAtPos(pos, 1)` 的 Y 大于 widget 底边（在译文下方）；
   - 编辑导致 `entry.to` 落入行中间的场景：直接用 `entry.to` 指向某行中间偏移构造 entry，断言挂载后文本行未被劈开（吸附到了该行 `line.to`）且 `coordsAtPos` 行为正常。
3. 纯函数测试：`blockWidgetAnchorAt`（LF/CRLF/越界/行中/负值）、`flattenInlineText`（多行译文折成一行无 `\n`）、`BelowWidget` `estimatedHeight`/`lineBreaks`、`PendingWidget` `estimatedHeight`。
4. CSS 静态断言（放 `stylesWiring.test.ts` 新增 `it` 或 cursor 测试内读 CSS）：抽出 `.cm-editor .cm-comment-translation--below { ... }` 首个匹配块，断言含 `margin: 0` 且不含 `margin: 2px` 之类非零 margin 声明（写正则精准匹配块内容而非全文）。

### 3.2 变异验证（必做）

1. `toDecoration` 的 `'block-widget'` 去掉 `side: 1`（回 `0`）→ `commentCursorStability.test.ts` 应红（空行或 `coordsAtPos` null）。
2. `blockWidgetAnchorAt` 直接返回 `entryTo` 不吸附行尾 → 「行中间 entry.to 不劈行」用例必须红。
3. `commentDecorationsPlugin.update` 删掉 `requestMeasure()` → `requestMeasure` 调用 spy/计数断言测试变红（可在测试里 spy `view.requestMeasure` 用 `vi.spyOn(view, 'requestMeasure')` 断言推送后被调用）。
4. CSS `.cm-comment-translation--below` 恢复 `margin: 2px 0 4px` → CSS 静态测试红。
