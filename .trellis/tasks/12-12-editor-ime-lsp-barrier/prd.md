# 阻断 IME 组字期间的 LSP 同步和请求

## Goal

让编辑器 LSP 在 IME composition 期间看不到临时拼音/组合文本：当前文件不发送 `didChange`，completion、hover、signature help 和语义请求不因临时事务发起；组合结束后使用最终文档状态恢复同步。

## Scope

- 复用父任务与 `editor-ime-local-barrier` 提供的 composition gate 和 settle/flush API。
- 在 Neeko 应用层门控自定义 completion、hover、signature、显式导航和相关语义入口。
- 为锁定的 `@codemirror/lsp-client@6.2.5` 修改现有 patch：`Workspace.syncFiles()` 在 composing view 上保留 `unsyncedChanges`，不更新 workspace file version/doc；必要时同步上游 signature/autoSync 的最小调用点。
- 保持多文件客户端行为：一个文件组字时不能阻塞同一 LSP client 下其他文件的同步。

## Acceptance Criteria

- [x] 真实依赖测试证明 composing 文件调用 `client.sync()` 不发送 `didChange`、不清空 pending changes；composition 结束后最终 ChangeSet 最多同步一次。
- [x] composing 期间 completion、hover、signature 和由编辑器触发的语义请求不发 IPC；显式导航等待 settle 后使用最终 selection/文档位置。
- [x] 上游 500ms autoSync 到期时不会丢变更；组合结束后即使用户不再输入也会补发最终同步。
- [x] 普通 ASCII 输入、已有 completion/import strategy、诊断版本门和多文件 LSP 同步行为继续通过。
- [x] patch 只改 `@codemirror/lsp-client@6.2.5` 的必要 dist 路径；`pnpm install` 可重放，清理 Vite cache 后运行产物确认补丁实际加载。
- [x] 不复制输入法文本，不检测语言/输入法名称，不改变终端 IME 链路。

## Implementation notes（2026-12-12）

- patch 增加两处最小 hunks：`DefaultWorkspace.syncFiles()` 跳过组字 view（保留 `unsyncedChanges`/doc/version 不动，其他文件照常同步）；`getSignatureHelp()` 在组字期直接返回 null（不再 `client.sync()` + 请求）。
- 应用层入口：completion 源在调用上游前用 `isEditorCompositionActive` 拦截；自定义 hover 在 `hoverRequest` 内拦截；F12/引用/文件结构键位经 `runLspCommandAfterComposition` 等 settle 后用最新 selection 执行；Cmd+Click 在组字期直接忽略（不 `preventDefault`，不读临时坐标）。
- 新增 `lspSyncAfterComposition(client)`：按 `EditorView` 实例订阅 settle，边沿补一次 `client.sync()`；视图销毁后不再触碰 shared client。
- 补丁 hash 变化使 `pnpm-lock.yaml` 同步更新（patchedDependencies 记录），属预期。
- 测试锚点：`src/features/lsp/hooks/__tests__/lspCompositionBarrier.test.ts`（7 条，含正反对照与三次变异验证）、`lspKeymapAssembly.test.ts`、`useCmdClickGoToDefinition.test.ts` 组字用例。

## Dependency notes

- Depends on `editor-ime-local-barrier` for per-view composition state and settle notifications; do not invent another IME tracker.
- Explicit navigation waits for settle; passive completion/hover/signature queries are suppressed during composition and otherwise follow normal trigger behavior.
- The patch is restricted to per-view workspace synchronization. Its transport tests must prove pending changes survive, the final document/version advances correctly, and sibling file views still sync.

