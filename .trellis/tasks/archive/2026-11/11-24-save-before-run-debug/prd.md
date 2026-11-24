# Run/Debug 前自动保存脏编辑器文件

## Goal

用户点击 Run 或 Debug 时，Neeko 自动把当前执行 Workspace 中的脏编辑器文件写入磁盘；保存失败、未命名文件或不可写文件时阻断启动，避免构建/运行读取旧内容。

## Background and Confirmed Facts

- CodeMirror 编辑内容先进入 `src/shared/store/editorStore.ts`，文件 tab 通过 `FileTabData.isDirty` 表示内存内容与磁盘内容不同。
- 既有命名文件保存实现位于 `src/features/editor/hooks/useFileViewTabOps.ts`，写入使用 tab 自带 `WorkspaceSession` 与 `filePath`，成功后清除 dirty。
- 当前 Run/Debug 入口位于 `src/features/runner/exec/launch.ts`、`src/features/runner/hooks/useRunActions.ts` 以及 TitleBar 的 `DebugRunButton` / `debugStore`，没有统一保存前置。
- 工作区按 `WorkspaceSession.key` 分槽；保存不能把主仓或其它 worktree 的 tab 当成当前执行单元。
- 未命名 tab 需要 Save As 交互，不能在无交互的启动前置中假定它已经落盘。

## Requirements

- R1. 提供 editor 域命令式批量保存动作，读取 `editorStore` 当前快照，只处理指定 `WorkspaceSession` 的 file tabs。
- R2. 只自动保存 `isDirty === true` 且命名、可写的文件；clean 文件不触发写入，非 file tab 不参与。
- R3. 脏未命名 tab、只读 tab 或缺少合法 Workspace 时返回可分类失败，不弹 Save As 后继续执行；Run/Debug 不得启动。
- R4. 任一写盘失败都返回失败文件路径与错误原因，并保持失败 tab 的 dirty 状态；不得以“保存请求已发出”冒充保存成功。
- R5. 同一 Workspace 的并发保存请求必须复用/串行化同一 promise，不重复写相同内容；不同 Workspace 互不阻塞。
- R6. 通过 editor 对外公开 seam 注入 runner；runner 不深导 editor store 或直接调用文件 API。
- R7. 手动 Ctrl/Cmd+S、关闭 tab 的保存确认和现有 Save As 行为保持不变。

## Acceptance Criteria

- AC1. 当前 Workspace 有一个 dirty 命名文件时，启动前写盘成功，随后才允许 build/run/debug。
- AC2. 当前 Workspace 有 dirty 文件但另一个 Workspace 的 tab 也 dirty 时，只写当前 Workspace；另一 tab 仍 dirty。
- AC3. clean 文件、终端 tab、只读/虚拟不可写 tab 不被写盘；只读 dirty 或 dirty untitled 导致本次启动阻断并有明确通知。
- AC4. 模拟 `writeFileContent` 失败时，结果为失败并含文件路径/错误；后续 build/run/debug 调用次数为 0。
- AC5. 两个并发请求只产生一批写盘调用，结果一致；保存完成后重复请求不再写 clean tab。
- AC6. 既有 `saveTabById` 和 Ctrl/Cmd+S 测试继续通过；新增单测覆盖主仓、worktree、失败和并发场景。
- AC7. `pnpm check:quick` 通过，且无新增跨 feature 深导或 dirty 状态副本。

## Scope

- In: editor 批量保存 seam、runner 注入接口、Run/Debug 启动前保存接线与测试。
- Out: 保存事件触发自动编译；任意 Task Runner 自定义命令的自动保存策略；Save As UI 改造；构建产物新鲜度算法（由兄弟任务负责）。
