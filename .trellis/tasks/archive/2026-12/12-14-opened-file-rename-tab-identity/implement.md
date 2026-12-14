# Implement — 稳定 tab 实例与文件资源 Rename

## 执行顺序

### 0. 方案前置确认

- [x] 复核 `prd.md` / `design.md`：稳定 tab ID、FileRef 查找、目录递归迁移、普通 Rename 目标冲突、断点路径迁移。
- [x] 确认不扩展 `file-tree-changed` 事件去猜外部 Rename。
- [x] 确认现有 Save As 必须改走同一文件资源迁移入口。

### 1. 建立纯函数与失败回归

- [x] 在 `fileRef` 身份所有者中增加并测试 `FileRenamePlan` 的精确文件 / 目录前缀映射；覆盖相邻前缀、根目录、Windows 分隔符、虚拟 FileRef 不参与。
- [x] 增加稳定 `createFileTabId` 与 `findFileTabByPath` 纯测试。
- [x] 先写当前 bug 的回归测试：文件树 Rename 后 tab 仍旧名，确认 Red。
- [x] 为 editorStore 的资源迁移写 Red 用例：title / fileName / filePath 更新，tab.id、layout、内容、dirty、baseline、revision 保持。
- [x] 为目标 FileRef 冲突写 Red 用例：迁移原子失败，所有旧状态保持。

### 2. 稳定化 file tab 身份

- [x] 新文件 tab 生成 opaque stable ID，替换所有生产 `getTabId(tabKey, filePath)` 调用点：文件树、quick-open、history、LSP、DAP/source、terminal/task/agent links、Save As。
- [x] 统一所有“打开同一文件”逻辑走 `findFileTabByPath`；命中后使用现有 tab.id 设置 NavigateGoal / activate。
- [x] 删除或退役路径编码 `getTabId` 的 file-tab 语义，更新 hierarchy / navigation 文档与测试。
- [x] 更新相关测试夹具：不再断言 tab.id 等于路径，改断言 stable ID 与资源查找行为。

### 3. editorStore 文件资源迁移

- [x] 新增原子 `migrateFileTabPaths` store action；只写 file data/title，不写 id/layout。
- [x] 新增目标资源冲突预检与结果类型；迁移前所有判据通过才提交一次 `set`。
- [x] 改造 `retargetTabAfterSave`：目标 FileRef 已打开时保留“关闭源、激活目标”；否则调用统一资源迁移入口，不再 `updateTab + renameTab`。
- [x] 删除仅服务路径 ID 迁移的 `renameTab` 生产调用；若无其它消费者，删除接口与实现并替换测试。
- [x] 验证非受控编辑器不因资源路径更新而重建：tab.id / React key / EditorView 引用稳定。

### 4. 编辑器资源重绑

- [x] 拆分 `useEditorViewSnapshot` 的 FileRef 重绑和 tab unmount 生命周期。
- [x] Rename 后旧 editor view identity 注销、新 identity 登记同一 EditorView；不清 ref、不写旧快照。
- [x] 检查 LSP、Git change、Git blame、hierarchy、AI action 的 path 依赖与 cleanup；补资源重绑测试。
- [x] 断言当前 CodeMirror 文本、dirty 状态、selection、scroll memory、editor snapshot 都保留。

### 5. 文件树 Rename 结构化接线

- [x] 将 `onRenamePath` 改为携带 `path/newName/isDir` 的结构化请求，保证目录语义不丢。
- [x] 在 app 组合层构造 FileRenamePlan，先做 FileRef / stale tab / breakpoint 冲突预检。
- [x] 后端 Rename 成功后调用统一资源迁移；失败不触发任何前端 tab / breakpoint 迁移。
- [x] 保留现有文件树选择、目录刷新、Git status 刷新与错误通知语义。
- [x] 添加真实 Wrapper + FilesPanel 回归：文件、目录、目录外文件、多个 pane/surface、脏 tab。

### 6. 后端跨环境 Rename 冲突

- [x] 读取 `src-tauri/AGENTS.md` 与 file service/backend specs 后，在 Local `rename_path` 里对目标使用 `symlink_metadata` 冲突检查。
- [x] WSL/Remote 通过统一 executor 在 `mv` 前检查目标（文件、目录、dangling symlink 语义需固定）。
- [x] 返回 `AppError::Conflict`，命令层保持薄。
- [x] 后端测试固定 Local / remote command 构造与目标存在错误语义；不覆盖已有目标。

### 7. DAP 断点路径迁移

- [x] 在 breakpoint store/service 增加精确文件 / 目录前缀迁移，单锁更新路径 key，行号/enabled/muted 保持。
- [x] 持久化一次；活动会话旧路径清空、新路径下发 effective lines；沿用 session 级 warn 隔离。
- [x] 将 Rename 编排与 DAP 迁移接到同一个 app/backend resource rename boundary；避免前端另写 breakpoint map。
- [x] 前端 Rename 成功后经唯一 `useDebugStore.loadBreakpoints(projectId)` 读回 projection。
- [x] 增加单测：精确迁移、目录迁移、相邻前缀、空文件、disabled、muted、目标 key 冲突、活动 session。

### 8. 全链路验证与文档

- [x] 运行改动文件相关单测，确认 Red → Green 证据。
- [x] 检查 `getTabId(` 生产零调用（允许仅在明确迁移说明/历史测试中不存在）。
- [x] 检查 file Rename 失败时无 tab / breakpoint / layout 部分写入。
- [ ] 手工验证：Local / WSL / Remote；普通文件 / 目录；dirty editor；分屏 / pinned / dock；目标存在；保存；断点命中。**（需真机，未执行）**
- [x] 更新 `.trellis/spec/frontend/state-management.md` / editor document model / backend file or DAP spec，记录 stable tab ID、FileRef migration、Rename conflict contract。
- [x] 运行收尾质量门禁 `pnpm check:quick` 一次。
- [x] 运行 `python3 ./.trellis/scripts/task.py validate 12-14-opened-file-rename-tab-identity`。

## 风险与回滚点

- **稳定 ID 改造面大**：先完成 helper + lookup，再逐入口迁移；任一入口遗漏会表现为重复打开同文件。
- **EditorView path rebind**：先为 `useEditorViewSnapshot` 建立身份重绑测试，再接 Rename；否则可能出现 LSP 能用但 editor view registry 丢失。
- **文件系统与 DAP 非同一事务**：后端先做 DAP 冲突预检；持久化/adapter 下发失败沿用 DAP 的内存真相与 warn 契约，必要时提供重试；不把旧 tab 状态伪装成成功。
- **后端目标存在**：先写 service 测试再改 Local/WSL/Remote 分支；任一端仍覆盖目标即阻断验收。
- **回滚**：实现阶段任何批次失败，回滚该批代码与测试；不执行格式化之外的无关清理，不改用户工作区文件。

## 验证命令清单

```bash
# 单文件反馈循环（按改动域替换具体文件）
pnpm vitest run src/shared/utils/__tests__/fileRef.test.ts
pnpm vitest run src/shared/store/__tests__/editorStore.test.ts
pnpm vitest run src/features/editor/hooks/__tests__/useFileViewTabOpsOpenFile.test.ts
pnpm vitest run src/app/dock/wrappers/__tests__/FilesPanelWrapper.wiring.test.tsx

# Rust 断点 / 文件服务窄测
cd src-tauri && cargo test rename_path
cd src-tauri && cargo test breakpoint

# 收尾
cd .. && pnpm check:quick
python3 ./.trellis/scripts/task.py validate 12-14-opened-file-rename-tab-identity
```
