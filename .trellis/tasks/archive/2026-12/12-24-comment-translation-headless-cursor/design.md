# Design（父任务）：跨子任务边界与总览

## 1. 两个子任务的边界

| 子任务 | 主战场 | 对外契约 |
| --- | --- | --- |
| `12-24-comment-translation-headless` | Rust `agent/chat/translation/`、`agent/chat/adapter/opencode/`、`agent/hooks/`、`conversation/adapters/opencode/`、`common/identity_env.rs`；前端 `translation/tauriTurn.ts`、`api/translationApi.ts`、`shared/events.ts`、agent 可翻译判据 | 前端 `TranslationTurn.run(prompt, signal): Promise<string>` 不变；后端改一次性命令 `translation_run_once` + `translation_cancel`；移除 `translation_stream` 与 `TRANSLATION_EVENT` |
| `12-24-comment-translation-cursor` | `comment/commentView.ts`、`comment/commentDecorations.ts`、`styles/components/editor.css`、相关测试 | `CommentDisplayMode` / `CommentTranslationEntry` / `setCommentTranslations` 契约不变 |

## 2. 并行与冲突约定

- 实现顺序：先子任务 1（headless），后子任务 2（cursor）；不并行修改同一文件。
- `comment-translation.md` spec 更新：子任务 1 新增「无会话执行与 hook 静音」小节，子任务 2 更新 §5「呈现 / 渐进翻译与加载态」并补充块挂点契约；各自只改自己小节。
- 共同文件 `.trellis/spec/frontend/comment-translation.md` 不同时编辑（串行执行天然满足）。

## 3. 回滚形态

每个子任务独立提交业务 commit（或工作树独立可区分改动），回滚任一子任务不影响另一子任务的文件集。无数据库 schema 迁移、无持久化配置变更（`NEEKO_HOOK_SILENT` 只活在子进程 env，不落盘）。
