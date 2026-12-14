# Design — 文件资源重命名与稳定 tab 实例

## 1. 设计结论

采用“**稳定 tab 实例 ID + 独立文件资源身份**”模型。

```text
Tab 实例身份：tab.id（opaque、创建后不变）
文件资源身份：(tab.scope.session, FileRef(filePath))
布局身份：tab.id
编辑器视图身份：tab.id + tabKey（保持不变）
文件读写 / LSP / Git / DAP 身份：FileRef + WorkspaceSession
```

文件 Rename 只迁移资源地址：

```text
old FileRef -> new FileRef
Tab.id 不变
EditorView 不卸载
布局不变
```

这解决了当前 bug 的根因：当前 `getTabId(tabKey, filePath)` 同时承担 tab 实例身份和文件路径身份，导致文件改名被错误地实现成 tab ID 迁移。由于 `FileViewer` 使用 `tab.id` 作为 React key，路径改名会重建非受控 CodeMirror，带来快照与缓冲区丢失风险。

## 2. 边界与职责

### 2.1 FileRef 资源身份

在 `src/shared/utils/fileRef.ts` 增加/复用唯一的路径资源操作：

- 从 workspace root + tab path 得到 `FileRef`；
- 按 FileRef 查找两个路径是否是同一资源；
- 对真实 fs FileRef 执行精确文件改名或目录前缀改名；
- 目录匹配按路径段边界判断，不能用裸 `startsWith` 造成 `/src/a` 命中 `/src/abc`；
- jdt / dap-source 等虚拟 FileRef 不参与文件树 Rename。

路径改写只在身份所有者模块实现，消费方拿 `FileRenamePlan` 查询，不自造字符串归一。

建议的纯数据形状：

```ts
interface FileRenamePlan {
  root: string;
  oldPath: string;
  newPath: string;
  recursive: boolean;
}

// 返回新路径；不受影响 / 非 fs 资源返回 null。
rewriteFilePath(plan: FileRenamePlan, filePath: string): string | null;
```

### 2.2 稳定 tab ID 与 FileRef 查找

新增一个共享的 file-tab identity 公开面（可落在 `src/shared/utils/fileTabIdentity.ts`）：

```ts
createFileTabId(): string; // opaque，例如 file-tab:<uuid>
findFileTabByPath(tabs, workspaceRoot, filePath): Tab | undefined;
```

`findFileTabByPath` 内部必须使用 FileRef/sameFile 判定。所有打开文件入口统一使用它：

- 文件树打开；
- quick-open / recent / navigation history；
- LSP / DAP / terminal / task / agent link 打开源文件；
- Save As 目标 tab 查找。

新增 file tab 时生成稳定 opaque ID；不能再用 `getTabId(tabKey, filePath)` 作为 file tab ID。`tab.id` 仍用于所有布局和 React key，但不再编码路径。

### 2.3 editorStore

在 `editorStore` 增加一个原子文件资源迁移动作，语义类似：

```ts
migrateFileTabPaths(tabKey, plan): FileTabMigrationResult
```

动作在单次 Zustand `set` 中：

1. 遍历指定 workspace 的 file tabs；
2. 用 `rewriteFilePath(plan, tab.data.filePath)` 得到受影响 tab 的新路径；
3. 更新 `data.filePath`、`data.fileName`、`title`；
4. 保留 `tab.id`、所有内容字段、脏状态、保存基线、revision、只读/虚拟字段；
5. 不修改 `editorLayout`，因为布局引用的是稳定 ID；
6. 在写入前确认目标 FileRef 不会和另一个未受影响 file tab 重复；冲突返回失败且不写任何 tab。

`renameTab()` 不再用于文件 Rename。现有 Save As 也改为调用同一资源迁移原语；Save As 的目标文件已打开时继续沿用现有“关闭源、激活目标”的明确行为，目标不存在时只更新 data，不改稳定 ID。

### 2.4 文件树 Rename 编排

文件树 Rename 的调用链改为携带结构化请求，避免 `isDir` 丢失：

```ts
interface RenamePathRequest {
  path: string;       // workspace root 相对路径
  newName: string;
  isDir: boolean;
}
```

`FilesPanelWrapper` 作为 app 组合层编排：

1. 由当前 `WorkspaceSession` 和 workspace root 构造结构化 Rename 请求；
2. 用 editorStore 的 FileRef 查找做 stale tab 防御，并检查本地 tab 资源冲突；
3. 调用后端统一 Rename 编排命令（文件系统 + DAP 断点迁移）；
4. 命令成功后调用 `editorStore.migrateFileTabPaths`；
5. 通过唯一 `useDebugStore.loadBreakpoints(projectId)` 重新读取断点 projection；
6. 刷新文件树、Git status，并保留现有选中节点更新。

后端失败时不执行前端资源迁移。前端资源迁移若因理论上的并发 stale 状态失败，必须暴露错误，不产生半迁移；实现前应在同一编排边界完成冲突预检。

### 2.5 后端 Rename 语义

普通 Rename 对齐 VS Code：目标存在即冲突，不覆盖。

`src-tauri/src/common/file/services/path_ops.rs`：

- Local：`symlink_metadata(full_new)` 命中则返回 `AppError::Conflict`；这样 dangling symlink 也不会被覆盖；
- WSL / Remote：在 `mv` 前分别用统一执行接口检查目标存在（文件和目录都覆盖）；命中返回 `AppError::Conflict`；
- 不改变 `rename_path` 的参数语义；命令层仍只调度 service。

后端检查是最终判据，前端不能用检查代替后端原子检查。目标存在错误文案应告诉用户换名，不提示覆盖。

### 2.6 DAP 断点迁移

断点是 `(projectId, filePath)` 的独立资源投影，必须和文件 Rename 一起迁移。

后端新增 DAP breakpoint service 的路径迁移能力，使用同一份 `FileRenamePlan` 的语义：

- 精确文件：只改一个 file key；
- 目录：改所有目录下的 file key，保留相对后缀；
- 行号、enabled、全局 muted 位不变；
- 单锁内完成内存 key 迁移，持久化一次；
- 活动会话对旧路径下发空集合、对新路径下发原 effective 集合；单 session 下发失败沿用当前逐 session warn 隔离语义；
- 目标 breakpoint key 若已有 stale 数据，不阻止合法 Rename；按行合并：目标独有行保留，源路径同一行覆盖目标行（源路径当前意图优先），源路径 disabled/enabled 位覆盖同一行；全局 muted 位不变。

文件系统 Rename 与 DAP 迁移是两个有副作用的子系统，不能假装共享一个 Rust Mutex。推荐把它们收进**后端的单一资源 Rename 编排命令**：命令层只接收结构化请求并调 service/manager，具体编排落 service。

1. 后端在同一个 Rename 请求中校验目标不存在；
2. 在文件系统改名前读取 DAP 源/目标断点快照，按 FileRef 计划预计算合并结果（stale 目标断点不冲突，源同一行优先）；
3. 文件系统 Rename 成功；
4. 文件系统成功后把预计算的 breakpoint map 写入内存并持久化；持久化失败沿用 DAP 的“内存为用户意图、落盘 warn”契约；
5. 对活动 session 旧路径下发空集合、新路径下发 effective 合并集合；逐 session/file 失败 warn 隔离；
6. 命令返回明确的 RenameResult（旧/新路径、kind、是否迁移了断点）；前端只有在命令成功返回后更新 editorStore 资源地址并重新加载 debug projection。

文件系统失败时绝不改 tab / breakpoint。由于目标存在、FileRef 冲突和断点合并均在改盘前完成，确定性冲突不会在改盘后才暴露。若极端情况下 DAP 持久化失败，文件与内存用户意图已经成功迁移，前端仍按 RenameResult 提交 tab；这与既有 DAP 内存真相契约一致。

### 2.7 前端 debug projection

后端 Rename 成功后，前端通过既有 `useDebugStore.loadBreakpoints(projectId)` 重新读取项目断点快照，避免消费侧维护第二份迁移逻辑。编辑器路径更新后，`useEditorBreakpoints` 会按新的 `absFilePath` 读取；快照到达后重新派发 CodeMirror breakpoint field。

如果实现选择新增返回迁移后的 breakpoint snapshot，则仍必须只保留一个 debug store 写入口；不能在 wrapper 同时手写 map 和调用 load。

### 2.8 编辑器视图重新绑定

稳定 `tab.id` 保证 React/CodeMirror 不重建，但 FileRef 相关注册需要跟随 `filePath` 变化：

- `useLspClient` 已按 `filePath/fileUri` effect 重新 claim/release；
- Git change / blame / hierarchy / AI action 已按 file path 或 identity 依赖，检查它们的 cleanup 与重装；
- `useEditorViewSnapshot` 的 tab 实例快照 effect 不能在 `absFilePath` 变化时把同一个 EditorView 当作卸载。需要拆出“资源身份重绑”与“视图实例卸载”两个生命周期：
  - path 变化：注销旧 FileRef 的 editor view，登记新 FileRef 的同一个 view；不清 `editorViewRef`，不写旧快照；
  - tab unmount：按当前登记身份注销，保存一次快照；
- `editorInsertPort` 按稳定 `(tabKey, tabId)`，不变；
- `useEditorDocSync` 按稳定 tab id，继续把同一个视图的回写落到同一 tab；
- `hierarchyCursorStore` 的 projection key 继续用稳定 tab id，文件路径只作为 loader/navigation 资源参数。

这条生命周期拆分是方案的关键实现点，必须有回归测试：Rename 后 EditorView 引用不变、旧 FileRef 注册被清理、新 FileRef 注册存在、当前文本/选择/滚动保持。

## 3. 兼容性与迁移

- tab 不持久化，无旧 session 数据迁移；运行中的 tab ID 从路径编码切换为 opaque 只影响新建 tab。
- navigation history 继续存 filePath；恢复时先按 FileRef 查现有 tab，命中后使用实际 stable tab id；未命中再生成 opaque id。
- `NavigateGoal` 的 `tabId` 继续使用实际 tab 实例 ID，不再从 filePath 计算。
- `getTabId` 生产调用点全部删除或改为 `findFileTabByPath + createFileTabId`；不能保留两套打开文件判定。
- `retargetTabAfterSave` 不再先 update 再 `renameTab`；改为单一 file resource migration。
- 断点配置 wire 仍使用 file path，只有路径 key 被迁移；mute/line semantics 不变。
- `file-tree-changed` 仍只负责目录刷新；外部 watcher 没有 old→new 映射时不迁移 tab/断点。

## 4. 主要取舍

| 方案 | 优点 | 缺点 | 决定 |
| --- | --- | --- | --- |
| 路径编码 tab ID，Rename 时改 ID | 改动局部，保留旧 lookup | 强制 React/CodeMirror 重建；非受控文本、快照、旁表迁移复杂 | 放弃 |
| 稳定 tab ID + FileRef 资源地址 | Rename 不重建编辑器；布局/快照天然稳定；模型符合 VS Code working copy | 所有按 `getTabId` 查找的入口要改为 FileRef lookup；需要补路径资源迁移 API | 采用 |
| 允许普通 Rename 覆盖目标 | 表面快捷 | 数据丢失、脏 tab 合并无定义、跨平台行为不一致 | 放弃 |
| 目标存在即冲突 | VS Code 语义、跨平台可测、无覆盖风险 | 用户需换名 | 采用 |

## 5. 回滚

纯运行态 tab / breakpoint schema 变化，不改 sessions 持久化格式。回滚提交即可；若已有运行 tab，不跨重启持久化，因此不存在数据迁移脚本。后端新增 Conflict 语义需同步回滚前端错误展示与测试。
