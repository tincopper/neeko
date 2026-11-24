# 设计：Run/Debug 前的 Workspace 脏文件保存

## 1. 所有权

保存判定属于 editor 域，运行/调试只消费一个注入的 `saveDirtyFiles()` 能力。不要把 `editorStore`、`writeFileContent` 或 tab 身份规则复制到 runner。

```text
editorStore.tabs[WorkspaceSession.key]
  → editor save service（按 tab 自带 session/path 写入）
  → FileActions / app composition 注入
  → runner preflight
```

建议新增 `src/features/editor/` 下的公开动作模块（如 `saveDirtyFiles.ts`），纯批处理编排不放 React hook；既有 `useFileViewTabOps` 的单 tab 保存实现可提取共享纯动作，避免批量保存复制 Local/WSL/SSH 与错误处理。

## 2. 保存算法

1. 从 `editorStore.getState()` 读取 `tabs[session.key]` 快照。
2. 筛出 file tab 且 `isDirty`；`readOnly`、`isUntitled` 或缺失 workspace session 分类失败。
3. 对命名可写 tab 按稳定 tab 顺序逐个保存，复用 tab 自带 `WorkspaceSession` / `filePath`。
4. 每次写成功后只更新该 tab 的 content/isDirty；写失败立即返回失败，不吞异常。
5. 没有 dirty tab 返回成功且零写入。

批量保存不以“当前激活 tab”作为范围，避免分屏/后台 tab 漏保存；也不扫描其它 workspace，避免运行 worktree A 时修改主仓。

## 3. 并发

模块级 `Map<WorkspaceKey, Promise<Result>>` 作为**in-flight 操作协调器**，不是状态镜像：它只表示正在进行的动作，完成后删除；事实仍来自 `editorStore`。同 key 请求返回同一 promise；不同 key 可并行。

实现阶段需防止同步异常导致 map 残留（`finally` 删除且只删除当前 promise）。若 runner 层已有更高层启动互斥，保存 helper 仍保持幂等。

## 4. Runner 接线

`TestActionContext` 增加可选 `beforeStart?: () => Promise<boolean>`，或由 `runTarget`/`debugTarget` 接受独立 preflight 依赖；推荐将依赖挂在动作上下文，纯测试可传 fake，生产由 `useRunActions` 注入当前 Workspace 保存函数。

入口顺序：

```text
runTarget/debugTarget
  → beforeStart()
  → runner.planTestRun / planMainRun / planDebug
  → runTask / native build / DAP
```

保存失败的错误通知由 preflight 统一发出；语言模块不应知道 editor 保存细节。Debug 面板可以先打开 pending，但在保存完成前不可调用 DAP/build；Run 不创建 Task Console 进程。

TitleBar `DebugRunButton` 不经过 `useRunActions`，需要在 `debugStore.start` / `debugEntry` 的公共启动入口接入同一 app-level save service。若当前组合层无法直接注入，先把保存服务注册为 app 组合根提供的命令式端口，但不得在 debug store 内维护 tab/dirty 副本。

## 5. 错误分类

- `untitled`: `Save <file> before running or debugging.`
- `read-only`: `Cannot run or debug with unsaved read-only file <file>.`
- `write-failed`: `Failed to save <file> before running or debugging: <reason>.`

文案英文，符合后端/前端用户文案约定；测试按分类/关键内容断言，不绑定整句无关标点。
