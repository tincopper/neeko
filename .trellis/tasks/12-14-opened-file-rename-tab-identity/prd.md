# 重命名已打开文件后同步 tab 身份

## 目标

文件树中重命名一个已经打开的文件后，编辑器 tab 必须继续代表重命名后的同一个文件：tab 名称立即更新，文件路径与 tab 身份同步迁移，未保存内容和布局状态保持不变。

## 用户价值

用户在文件树执行 Rename 后，打开的编辑器不会继续显示旧文件名，也不会在后续保存、重新打开或切换 tab 时指向已不存在的旧路径。

## 问题证据

文件树重命名链路位于 `src/app/dock/wrappers/FilesPanelWrapper.tsx:140-151`：成功后调用后端 `renamePath`、刷新文件树和 Git 状态，但没有写入 `useEditorStore`。

`src/features/file/hooks/useFileInlineEdit.ts:104` 在重命名成功后只通过 `onRenamed` 更新文件树选择节点。

文件 tab 的展示和身份分散在：

- `Tab.title`：`src/features/editor/components/TabItem.tsx:47` 直接经 `resolveTabTitle` 渲染；
- `FileTabData.filePath` / `fileName`：保存和编辑器子组件消费；
- `tab.id`：当前由 `src/shared/utils/fileTree.ts:182` 按 workspace key + canonical 文件路径构造，但这会把 tab 实例身份与文件资源身份耦合；方案将改为稳定的 tab 实例 id；
- 布局的 tab id 列表：只引用稳定 tab 实例 id，不因文件 Rename 改写；
- 编辑器相关路径闭包：例如 `src/features/editor/hooks/useFileViewTabOps.ts:184` 保存时读取 tab data 的 `filePath`。

临时 UI 复现已经命中真实链路：重命名 `a.ts` 为 `b.ts` 后，文件树显示 `b.ts`，但 store 中打开 tab 仍为 `title: a.ts`、`filePath: /demo/a.ts`、`fileName: a.ts`。临时复现文件已删除。

现有 `renameTab()` 只修改 id 和布局引用，并不修改 `FileTabData`；Save As 的 `retargetTabAfterSave()` 需要先 `updateTab` 再 `renameTab`，说明当前 store 没有一个完整的文件资源迁移原语。方案会停止用 `renameTab` 表达文件 Rename，改为稳定 tab 实例 id + 独立 FileRef 资源地址。

现有 `file-tree-changed` 事件只携带受影响目录，不携带旧路径到新路径的映射（`src/shared/types/file.ts:120-129`），因此通用事件刷新无法可靠推导重命名关系。

`src/features/editor/components/FileViewer.tsx` 以 `tab.id` 作为每个 `FileEditor` 的 React key，且每个 pane 的 FileViewer 会保活其 file tab 编辑器；当前 `tab.id` 随路径变化会强制重建编辑器。方案改为稳定 tab 实例 id，使 Rename 只更新 FileRef 资源地址，不卸载 CodeMirror，也不需要在迁移期间 flush / 重建视图。

视图滚动 / 选区快照在 `src/shared/utils/editorViewState.ts` 按 `(tabKey, tabId, variant)` 缓存；稳定 tab id 使快照天然保留。LSP、Git change、blame、AI action 等按 FileRef 注册的资源会因 `filePath` prop 变化重新绑定。调试断点则另在 `debugStore` 按 `(projectId, filePath)` 存储，编辑器按当前 `absFilePath` 读取；不迁移时重命名后的文件会失去原路径下的断点。用户已确认断点也随文件/目录路径迁移。

## 第一性原理约束

1. 文件资源地址是 `(WorkspaceSession, FileRef)`；tab 实例 id 是稳定 UI 身份，不是文件路径的编码。布局、React key、flush、视图快照和插入端口只依赖 tab 实例 id；文件读写、LSP、Git、断点按 FileRef。
2. 文件重命名是资源地址迁移，不是 tab 实例迁移，也不是只改 tab 标题。
3. 资源迁移必须是一个原子 store 操作，单次更新所有受影响 file tab 的 `filePath`、`fileName`、`title`；tab id 和布局不变。
4. 重命名不应丢弃编辑器缓冲区、`isDirty`、`savedContent`、`contentRevision`、外部修改标记或当前视图的滚动/选区状态；稳定 tab id 使该不变量由结构保证。
5. 同一 workspace + FileRef 只能有一个 file tab；打开文件必须按 FileRef 去重，而不是按路径编码的 tab id 猜测。
6. 目录重命名会影响所有后代文件 tab；文件重命名只影响精确源路径。两者必须由同一个 FileRef 路径重写规则处理。
7. 后端 rename 成功后才允许提交前端资源迁移；失败时旧资源地址、tab 数据、断点和布局保持不变。
8. 普通 Rename 不覆盖已有目标；目标存在检查必须在 Local / WSL / Remote 三端语义一致。
9. 调试断点是路径归属的文件状态，文件改名应把断点集合连同新路径迁移，保持行号与 enabled 意图不变。

## 需求

### R1：单文件重命名同步

文件树重命名普通文件成功后，精确匹配旧 canonical 路径的所有打开 file tab 同步到新 canonical 路径，并更新：

- `Tab.title`
- `FileTabData.filePath`
- `FileTabData.fileName`
- 不改变稳定 `tab.id`
- 不改变布局中的 tab id 引用

### R2：目录重命名同步

目录重命名成功后，所有位于该目录下的已打开 file tab 按相同相对后缀迁移到新目录；目录自身不作为 file tab 迁移对象。用户已选择按推荐方案将目录及后代 tab 纳入本次范围。

### R3：编辑器状态保持

迁移后 tab 的内容、脏状态、保存基线、外部修改状态、内容 revision、只读/虚拟文档字段、所在布局与视图滚动 / 选区快照不发生非必要变化；稳定 tab id 保证已挂载编辑器不因 Rename 重建，当前缓冲区继续留在同一个 EditorView。

### R4：冲突处理与 Rename 语义

普通 Rename 遵循 VS Code 语义：目标路径已存在时，Rename 失败并提示用户换名；不得覆盖目标文件或目录。原路径、目标路径、所有 tab 内容、断点和布局保持不变。

前端可在后端调用前做同 workspace 内的目标身份预检，以避免 stale tab 造成重复身份；这不是普通路径存在时的另一套用户语义，而是防御性一致性检查。后端仍必须以文件系统事实为最终判据，Local / WSL / Remote 都要保持“目标存在即冲突”的一致行为。

本任务不引入覆盖式 Rename。未来若支持 Replace，应是另一个明确动作，要求脏 tab 确认、目标内容处理和失败回滚。

**VS Code 参照事实**：Explorer 的普通 Rename 在输入校验阶段发现同目录已有同名文件/目录时直接报错；提交的 `ResourceFileEdit(source, target)` 不带 `overwrite`，文件服务在目标存在时返回 move conflict。覆盖是 Copy/Paste 等另一个显式动作。Neeko 应对齐这个边界，而不是把“目标 tab 已打开”当作独立的用户语义。

### R5：单一迁移入口

文件树 Rename 和现有 Save As 身份迁移应共享同一个 store/domain 级文件资源迁移原语，统一更新 `filePath`、`fileName`、`title`，不改稳定 tab id 或布局。所有打开文件入口共享同一个按 FileRef 查找/去重原语。

### R6：事件边界

不通过现有只含目录的 `file-tree-changed` 事件猜测重命名映射。重命名 UI 成功回调应携带明确的旧路径、新路径和文件/目录类型；外部 watcher 事件若没有旧新映射，继续只刷新文件树和内容，不能擅自迁移 tab。

### R7：断点路径迁移

文件或目录 Rename 成功后，迁移受影响的项目断点路径：文件只迁精确路径，目录迁移其下所有断点路径。断点行号、enabled 位和 mute 状态不变；旧路径不再保留同一组断点，新路径能被编辑器读取并由 DAP 同步到活动会话。

## 验收标准

- AC1：打开 `a.ts`，从文件树改名为 `b.ts`，tab 在同一 tab 位置立即显示 `b.ts`。
- AC2：路径映射涉及的每个 tab 在布局所有位置（left/right/pinned/docked）都保持同一稳定 tab ID，tab 数量、顺序、激活状态、surface 归属不变；不存在幽灵 ID 或重复布局归属。
- AC3：重命名后保存写入新路径；旧路径不再作为该 tab 的保存目标，且 tab 实例与编辑器视图不重建。
- AC4：重命名一个有未保存编辑的文件，编辑内容和脏状态保留，重命名不会触发重新读取覆盖缓冲区。
- AC5：目录改名后，目录下多个已打开文件的 tab 都迁移到新目录；目录外文件不受影响。
- AC6：目标路径已有文件或目录时，Rename 按 VS Code 语义失败，不覆盖目标；原 tab、断点、文件内容和布局保持不变。
- AC7：目标路径不存在但存在 stale tab 资源身份时，前端 FileRef guard 不产生重复文件 tab，Rename 不提交部分迁移。
- AC8：后端 Rename 失败时，tab 标题、资源路径、稳定 id、断点和布局都保持旧状态。
- AC9：现有 Save As 身份迁移继续通过同一迁移原语工作，既有行为不回归。
- AC10：增加能在当前 bug 上失败的回归测试，并覆盖单文件、目录、脏 tab、布局和冲突边界。
- AC11：路径映射涉及的断点集合迁到对应新路径，行号、enabled 与 mute 语义不变；DAP 持久化和活动会话重新下发使用新路径，旧路径集合清除。

## 非目标

- 不通过文件 watcher 的目录刷新自动推断外部重命名。
- 不引入覆盖式 Rename / Replace 动作；普通 Rename 的目标存在冲突语义属于本任务的跨环境一致性修正。
- 不重构所有 tab 类型；本需求只涉及 `file` tab 的路径身份迁移。
- 不改变用户在文件树中选择节点、展开目录或 Git 状态刷新的既有语义，除非身份迁移要求同步其路径。

## 方案审阅时确认

- 普通 Rename 目标存在时遵循 VS Code：失败并要求换名，不覆盖目标；stale tab 只作为前端身份防御。
