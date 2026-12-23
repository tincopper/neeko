# Implement：渐进式分段翻译与翻译中动画

## 顺序

1. **Red：引擎** `translateSegments.test.ts`
   - 补按组凑批（不同组不混批、组内可合批）、缓存命中先回调、strict 重试只回调最终结果、abort 保留已完成、transport 失败 outcome 用例；确认变红。
2. **Green：引擎** `translateSegments.ts`
   - 增加 `EngineSegment.groupKey`、`SegmentOutcome`、`onOutcomes`、`cacheOnly`、`turn?`；按组切分后组内 `planTranslationBatches`；缓存命中/批结束（含重试后）产出 outcomes；保持返回字段兼容。
3. **Red：控制器** `useCommentTranslation.test.ts`
   - 补 pending → 替换 → 结束清理、abort 清理、`rangeLines` 过滤与 scoped 合并（保留外部 entries）、`cacheOnly` 零 turn 用例；确认变红。
4. **Green：控制器** `useCommentTranslation.ts`
   - 增加 `onUpdate` / `cacheOnly` / `rangeLines` / `turn?`；GroupState 聚合、pending 生成与替换、按文档顺序取首个失败原因、scoped 合并、结束/中止清理；更新 `CommentTranslationResult` 计数口径。
5. **Red/Green：数据与渲染**
   - `commentTranslations.ts` 加 `pending`；`commentDecorations.ts` 支持 pending spec；`commentView.ts` 加 `PendingWidget` / hover pending / `toDecoration` 分支。
   - `styles/components/editor.css` 加 pending 骨架与 shimmer 动画 + reduced-motion；更新 `stylesWiring.test.ts`。
6. **Red/Green：Hook** `useCommentTranslateActions.test.ts`
   - 补渐进多次 push、`modeRef`、`runRange`/`restoreFromCache` 骨架、停止清 pending、异常清理；实现 `execute`、`modeRef`、`runningRef`、`onUpdate` 接线。
7. **验证与收尾**
   - 运行相关单测（`pnpm vitest run` 针对上述文件）；确认既有 `entryWiring` / `editorWiring` / `singleSourceGuards` 不回归；如改动影响 spec，同步 `.trellis/spec/frontend/comment-translation.md`。
   - 不主动跑全量 `pnpm check`；子任务收尾按项目流程执行一次 `pnpm check:quick`。

## 风险点

- 组级 settled 判定必须覆盖「同地址被多组共享」；地址去重/alias 展开后不能漏组或重复计数。
- pending 只能在当前 run 存在；中止、异常、重试、选区合并路径都要清掉。
- `turn` 在 `cacheOnly` 下不得被创建/调用；非 cacheOnly 缺 turn 显式报错而非静默失败。
- 渲染层 pending widget 不得拦截事件/选中，不得进 `useEditorExtensions` 依赖；CSS 遵守 token 与 reduced-motion。
