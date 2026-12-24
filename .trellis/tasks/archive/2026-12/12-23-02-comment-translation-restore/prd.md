# 注释译文缓存恢复（切 tab / 重开文件 / 重启）

> 子任务：父任务 `12-23-comment-translation-ux`。依赖子任务 `12-23-01-comment-translation-progressive` 的 `cacheOnly` 控制器入口与渐进入口。

## Goal

切换 tab 后切回、关闭后重新打开文件、重启应用后重新打开文件时，自动从现有持久化段级缓存还原已有注释译文，不重复请求模型，并恢复头部状态统计。

## Requirements

- R2.1 视图创建/重建后自动触发 cache-only 恢复：重新提取/分组/分段并查询共享持久化缓存（`getSharedCommentCache()`），把命中段重建为 entries 推送编辑器。
- R2.2 恢复全程不调用模型 turn；不新增 entries 级持久化镜像存储，SQLite 段级缓存保持唯一事实源。
- R2.3 内容未变的注释段命中缓存并显示；已修改/删除的段不显示旧译文；位置按当前文档重算。
- R2.4 恢复后头部状态（`total` / `done` / `failed` / `cacheHits` / `codeSegments` / `skippedGroups`）正确反映缓存命中；部分命中时点击翻译只请求缺失段（缓存命中组立即显示）。
- R2.5 视图创建通知要覆盖「视图在按钮挂载后才创建」「预览切回源码重建视图」「切 tab 重挂载」；StrictMode/重复挂载幂等。
- R2.6 恢复不得与正在进行的翻译/选区翻译竞争：迟到或过期恢复结果不得覆盖新结果；卸载/视图销毁后丢弃。
- R2.7 保持现有「文档内容变化清空译文」语义与 `autoWarm` 行为不回退。

## Acceptance Criteria

- [x] 同一文件首次翻译后卸载视图/重挂载（模拟切 tab 回来），已有译文自动出现且模型 turn 零调用，头部统计恢复。
- [x] 关闭后重开（新建 EditorView）与重启场景（持久化缓存命中）走同一恢复路径；`cacheOnly` 不调用 `createTauriTurn`/`turn.run`。
- [x] 修改部分注释后重新打开，仅未变段显示译文；旧地址/已删注释不出现。
- [x] 恢复在途时用户点击开始翻译，恢复结果不会覆盖翻译结果；卸载后迟到恢复结果被丢弃。
- [x] 视图创建订阅可退订、只匹配当前视图；StrictMode 双挂载不重复恢复/不抖动。
- [x] 既有 `useCommentTranslateActions` / `useCommentTranslation` 测试与新增恢复测试全绿。

## Dependencies / Out of Scope

- 前置：`12-23-01-comment-translation-progressive`（`cacheOnly`、`run` 返回结果/守卫、渐进 push）。
- 不实现失败诊断持久化（子任务 3）与选区翻译入口（子任务 4）。
- 不做 entries 级 SQLite 持久化；不新增 Rust 命令或缓存 namespace。
