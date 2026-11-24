# 实施计划：Run/Debug 前自动保存脏文件

## 0. 前置

- [ ] 读根 `AGENTS.md` 与 `src/AGENTS.md`。
- [ ] 读 `.trellis/spec/frontend/state-management.md`、`hook-guidelines.md`、`api-layer.md`、`unit-test/frontend-testing.md`。
- [ ] 启动 child task 后再改代码；实现不提交。

## 1. Editor 保存服务

- [ ] 在 editor 域新增命令式批量保存模块，输入 `WorkspaceSession`，从 `editorStore` 读该 key 的当前 tabs。
- [ ] 提取/复用 `useFileViewTabOps` 的命名文件写入与成功后更新逻辑，确保 tab scope 是唯一地址来源。
- [ ] 明确 untitled/read-only/写失败结果类型，不能以 false/null 混淆三类原因。
- [ ] 加 per-Workspace in-flight promise 协调；完成/异常均清理。
- [ ] 在 editor 门面导出公开动作与结果类型。

## 2. Runner preflight seam

- [ ] 为 Run/Debug 动作上下文增加保存前置能力，保持 runner 不直接导入 editor 内部。
- [ ] `useRunActions` 从当前 tab workspace 注入批量保存动作；gutter Run/Debug 共享。
- [ ] `runTarget` / `debugTarget` 在任何语言 plan/build/DAP 前 await 保存；失败发通知并 return。
- [ ] 确认启动前不创建 Task Console 进程；Debug 失败使用既有 Debug 失败出口或明确保存错误出口。

## 3. TitleBar DAP 入口

- [ ] `DebugRunButton` 的 `start` / `debugEntry` 路径接入同一保存服务；当前文件无文件 tab 时按 Workspace 保存 dirty tabs。
- [ ] `debugStore.startWithConfig` / Java attach/JDTLS 的重放不重复保存已 clean 内容，且不会绕过入口保存。
- [ ] 不强制普通 TaskRunButton 自动保存（范围外）。

## 4. 测试

- [ ] editor helper：clean、单/多 dirty、主仓/worktree 隔离、untitled、read-only、写失败、写入后清 dirty。
- [ ] 并发：同 workspace 两次调用只写一次；不同 workspace key 不串。
- [ ] runner：save 成功后才 plan/build/start；save false 时三者都未调用；Run 与 Debug 均覆盖。
- [ ] TitleBar/DAP：保存失败不调 `dapStartSession*` / Java attach；成功后继续既有启动。
- [ ] 旧手动保存与 close-confirm 测试回归。

## 5. 验证

- [ ] 先跑相关 Vitest 文件观察红绿。
- [ ] 收尾按根规范只跑一次 `pnpm check:quick`。
- [ ] 检查 `git diff --check` 与导入防火墙。


## 落地记录（2026-11-24）

- 新增 `src/features/editor/store/saveDirtyFiles.ts`：按 `WorkspaceSession` 批量保存；阻断
  untitled / read-only / binary / oversized / 写盘失败 / 写盘期间 buffer 变化；同 key in-flight 合并；
  `prepareWorkspaceForRun` 统一提示并复核 active Workspace。
- 新增 `src/shared/contexts/RunPreflightContext.tsx`：app 级保存门端口，由 `useAppShellData` 注入
  `fileView.saveDirtyFiles`；`FileEditor`（gutter）、`DebugRunButton`、`DebugPanel`（Rerun）共用。
- `features/runner`：`TestActionContext.workspace` 捕获发起单元；`runTarget/debugTarget` 先执行
  preflight 再进语言 plan/build；native build 与 Java artifact gate 透传 workspace；`runTask`
  接受捕获的 Workspace，避免异步等待后 cwd/项目漂移。
- 测试：`saveDirtyFiles.test.ts` 覆盖 Workspace 隔离 / untitled / read-only / 写失败 / 写期间编辑 /
  并发合并；`useRunActions.test.ts` 覆盖保存失败时 Run 不建任务、Debug 不触发无头构建。
- 门禁：`pnpm check:quick` 全绿（2026-11-24）。


## 复核记录（2026-11-24，trellis-check）

- Block：0。
- Warning 已处理：补了「in-flight map 完成后清理」与「不同 Workspace 不合并」测试；DebugPanel Rerun
  在保存后复检 active Workspace，切换单元则放弃重跑。
- 保留说明：TitleBar `DebugRunButton` 的组件级保存失败测试未单建（其保存动作与 gutter/DebugPanel
  共用 `prepareWorkspaceForRun`，该路径已被单元测试覆盖）；保存失败用户提示由
  `prepareWorkspaceForRun` 的 notificationStore 推送，含 untitled / 写失败 / workspace 变化三类测试。
- 最终门禁：`pnpm check:quick` 全绿（16 条护栏 / 改动文件单测）。
- 未提交代码（按仓库根规范，不主动提交）。


## 残留修复（2026-11-24 第二轮）

- `saveDirtyFiles`：binary / virtualUri / >512KB 从 `read-only` 拆为 `unsupported`，提示明确
  「binary, virtual, or larger than 512 KB」；新增两条用例断言不写盘。
- `useRunActions`：发起后 Workspace 变化不再静默返回，Run/Debug 各自推送错误提示；新增用例。
- `sessionSlice.start` / `startWithConfig`：入口处捕获 `activeWorkspaceRoot`，`loadConfigs`/启动链
  等待期间切换 worktree 不会改道；新增用例（loadConfigs 内切单元，断言旧 root）。
- 新增 `DebugRunButton.preflight.test.tsx`：save=false 时 `start` / `debugEntry` / `runEntry`
  均不调用；save=true 正常启动；保存期间切单元阻断。
- `DebugPanel.test.tsx`：Rerun 保存失败 / 保存期间切单元不重放；保存成功才重放。
- 验证：定向 116 tests 全绿；`pnpm check:quick` 全绿（16 条护栏）。
