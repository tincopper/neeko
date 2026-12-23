# Design：Locate Current File 的外部树寻址

## Boundary type

在 file feature 公开一个结构化 locator target：

```ts
type FileTreeLocateTarget =
  | { kind: 'workspace'; path: string }
  | { kind: 'external-fs'; path: string; languageId: string | null }
  | { kind: 'external-archive'; archivePath: string; entryPath: string; languageId: string }
  | null;
```

类型可以按现有命名调整，但域判据必须是 discriminant。workspace path 仍相对当前 tree root；external-fs 是目标环境 absolute path；external-archive 使用显式 archive node + 归档内相对条目。

## Tab archive locator

- 新增可选 `ExternalArchiveLocator` 字段于 `FileTabData` 与编辑器 `FileTab` 投影：`{ archivePath, entryPath }`。
- `archivePath` 定义为 External Libraries 树上用户可见的归档 node path（JDK `src.zip` 或 Maven binary jar）；`entryPath` 是相对于该归档的条目路径。
- `useExternalLibrariesTree.openFile` 从 `ExternalNodeMeta.archive` 传 locator 给 `openExternalReadOnlyFile`；`openFile.ts` 只保存它，不改变文件身份和 content/readOnly/origin。
- 为保持 locator 与可见树行一致，archive child id/locator 不以 response 的 `archiveSourcePath` 替换可见 `archivePath`。后续列举/读取仍把可见路径传后端，由 `effective_archive` 选择同目录 `-sources.jar`。如果需要保留实际 source path，只作为元数据单独命名，不可复用为 tree locator。

## Target projection and routing

- `useLocateFileInTree` 继续从 `selectActiveTab` 读取当前 tab；用 `relativeToRootOrNull(currentRoot, filePath)` 判断 workspace containment。命中时返回 workspace 相对 path。
- 未命中 workspace 的 filesystem tab 返回 external-fs；languageId 从现有 extension→language registry 派生，不新建语言映射。若 tab 有 `externalArchiveLocator`，返回 external-archive（优先于一般 filesystem identity）。
- Wrapper 只把 workspace target path 注入 `activeFilePath`；外部目标注入 external tree locate/current active flow。
- FilesPanel 的按钮和 tab-switch auto-locate 共用一个 `locateTarget` dispatcher：workspace → `state.locateFile`，外部 → `externalTree.locate`。自动定位关闭时跳过 dispatcher，仅保留手动按钮。

## External tree locate algorithm

- `useExternalLibrariesTree` 暴露 `locate(target): Promise<boolean>`。
- 若目标 language snapshot 未加载，先通过现有 external roots store `ensure(projectRoot, languageId)` 加载，并将 target language 纳入当前模型输入，不能要求项目 dirs 必须先出现该扩展名。
- External filesystem：按既有根/entry 元数据与 FileRef containment 找到唯一最长根；展开 External Libraries 顶层、root/entry 和目标路径上各级父目录（必要时调用 `listChildren`），最后用目标 FileRef 命中叶子并选择。
- External archive：按可见 `archivePath` 找到 archive root/container；把 `entryPath` 分段，逐层调用归档子项列举，选择集中 helper 生成的叶子 node id。
- 同一路径在多个语言/根快照命中时，优先使用 tab 的 languageId，再按最长 registered root；archive locator 始终精确锚定 archive node，不使用 basename。
- 失败返回 false；只影响外部树自己的 scoped expansion/selection，不调用 workspace loader。加载到 rows 后 `FileTreeList` 用最终 selected path 的 index 滚动，沿用既有滚动实现。

## Active / selected projection

- workspace tree active/selected 仍由既有 `buildFileTreeView`/`useFilePanelState` 生成。
- external tree 的 `selectedPath` 即高亮投影（组装 node 时命中行盖 `is_selected`）：**不另建外部 active 影子状态**，与红线 17（禁止影子副本）一致；外部目标不参与 workspace `is_active` 盖章。
- `FilesPanel` 将当前目标域的 selected path 提供给同一个 `FileTreeList`，避免 workspace/external 两份状态在同一帧互相覆盖；切换目标域时旧域选择可保留，但旧行不能继续 active。定位信号由工作区与面板定位入口合并后交给 `FileTreeList`，保证外部叶子已选中时重复定位仍触发滚动。

## Tests

- `useLocateFileInTree`: root/worktree 文件 target 不变；root 外 fs target；有 archive locator 的 tab target；无 file tab 为 null。
- `useExternalLibrariesTree`: 外部根 on-demand snapshot；fs parent chain；archive parent chain；FileRef 精确匹配；同名异根；失败无 workspace side effects。
- open path: JDK/Maven locator 被保存，`FileViewer` 不丢字段；ordinary external file 不带 locator。
- production wiring: 手动/自动定位都分流；autoLocate false；workspace loader 从不接外部路径；跨域切换 active/selected/scroll 正确。
