# 注释翻译渐进式分段翻译与翻译中动画

> 子任务：父任务 `12-23-comment-translation-ux`。为其余子任务提供增量产出、`cacheOnly` 与作用域合并契约。

## Goal

把注释翻译从「整文件算完一次性推送」改为按注释组/段渐进翻译：已完成的组立即显示译文，未完成的组在编辑器内显示加载动画；停止时保留已完成结果并清除加载态。

## Requirements

- R1.1 引擎 `translateSegments` 支持增量产出：缓存命中段先产出，随后按注释组边界分批（组内再按 tokenBudget 凑批），每批在 strict 重试结束后产出该批最终结果。
- R1.2 控制器 `runCommentTranslation` 提供 `onUpdate` 增量回调，按组聚合/重建 entry；普通翻译中未 settled 的组产出 `pending` 条目；组内所有可翻段 settled 后替换为最终 entry（译文或失败 chip）。
- R1.3 `CommentTranslationEntry` / `CommentDecoration` 支持 `pending`；`commentView` 在 `below` / `inline` 渲染加载占位动画，`hover` 显示「翻译中」提示，`off` 不渲染；CSS 使用现有 token 并尊重 `prefers-reduced-motion`。
- R1.4 停止（abort）保留已完成组结果、清除所有 pending 占位；不残留永久动画。
- R1.5 提供 `cacheOnly`（只读缓存不调用模型）与 `rangeLines`（选区行范围作用域）控制器入口；`onlyGroups` 与 `rangeLines` 均为 scoped 合并（作用域外 previous entries 保留）。
- R1.6 头部进度统计在渐进过程中更新；结束时口径与现有段级计数一致。
- R1.7 保持既有约束：译文不写文档、`code`/`fence` 不进 prompt、译文数据不进 `useEditorExtensions` 依赖、不新增裸定时器。

## Acceptance Criteria

- [x] 多注释组文件翻译时，先完成的组在其余组完成前显示译文；未完成组显示加载动画；全部完成后无 pending。
- [x] 停止后已完成结果保留、pending 消失；单组重试与整文件重翻译仍走渐进路径。
- [x] strict 重试成功的段不会先被标记为失败；重试仍失败的段在最终结果中保留失败原因/类型。
- [x] `cacheOnly` 模式模型 turn 零调用，只返回缓存命中 entries 与正确计数。
- [x] `rangeLines` 只处理与范围相交的组，不相关组不进入 prompt，作用域外 previous entries 保留。
- [x] 相关纯函数/hook/渲染单测与样式护栏通过；真实 `EditorView` 下 pending DOM 出现并在完成后消失。

## Dependencies / Out of Scope

- 无前置子任务；本子任务是 `restore` / `diagnostics` / `selection` 的前置。
- 不实现视图就绪恢复（子任务 2）、失败详情 UI/日志（子任务 3）、选区工具条入口（子任务 4）；只提供它们所需的控制器/引擎契约。


## 完成总结（2026-12-23）

- 引擎：`translateSegments` 支持 `groupKey` 按组凑批（组内按 tokenBudget 合批）、缓存命中先产出、strict 重试后只产出最终 `SegmentOutcome`、abort 不产出未处理批、`cacheOnly` 只读缓存零 turn 调用。
- 控制器：`runCommentTranslation` 支持 `onUpdate` 渐进推送（初始 pending → 组 settled 替换 → 结束/中止清 pending）、`cacheOnly`、`rangeLines` 作用域过滤与 scoped 合并（保留作用域外 entries）；`turn` 在 cacheOnly 下可缺省。
- 渲染：`CommentTranslationEntry.pending` / `CommentDecoration.pending`；`commentView` 新增 `PendingWidget`（below/inline 骨架条）与 hover pending 提示；`editor.css` 新增 shimmer 关键帧与 `prefers-reduced-motion` 降级。
- hook：拆分 `useCommentTranslationRunner`（264 行）+ `commentTranslationExecute`（107 行），`useCommentTranslateActions` 降到 147 行；`runningRef`/`modeRef`/`generationRef` 守卫并发、模式覆盖与过期结果；新增 `runRange` / `restoreFromCache`。
- 测试：`translateSegments` / `useCommentTranslation` / `commentDecorations` / `commentView` / `stylesWiring` / `useCommentTranslateActions` 新增用例全部通过；已做两组变异验证（按组凑批失效、pending 翻转均能变红）。
- 门禁：`pnpm check:quick` 全部通过（19 条护栏 0 违规 + 改动文件单测通过）。
