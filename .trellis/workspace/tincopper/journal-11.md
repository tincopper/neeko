# Journal - tincopper (Part 11)

> Continuation from `journal-10.md` (archived at ~2000 lines)
> Started: 2026-12-16

---



## Session 569: 分支右键菜单（切换面板/状态栏/Git Log ref 树）与菜单向下展开定位
<!-- trellis-session: v=2 fp=1f5a9e99d7d585af -->

**Date**: 2026-12-16
**Task**: 分支右键菜单（切换面板/状态栏/Git Log ref 树）与菜单向下展开定位
**Branch**: `main`

### Summary

实现截图式分支右键菜单 11 项（Compare 禁用占位）：后端新增 merge_branch/rebase_branch（失败也 wait_status_fresh 收口）、push_branch(+凭据，upstream 探测)、normalize_branch_ref；前端共享 builder + useBranchMenuActions + BranchActionDialogs 复用于 BranchSwitcherPanel（Git 面板/状态栏宿主）与 Git Log 左侧 ref 树分支行（useBranchContextMenu 控制器，Pull/Push 禁用、右键不改过滤）；共享 ContextMenu 定位改为贴光标向下展开、底部仅溢出量夹紧。spec: git-domain §10 补 merge/rebase 例外与 push_branch 豁免，护栏台账登记 NO_STATUS_IMPACT。验证：三轮 check（定向 cargo 测试 6/6、前端单测全绿、pnpm check:quick 46 护栏全绿）+ 用户手动冒烟确认。后续：Compare 真实双 ref 对比另开任务。

### Git Commits

| Hash | Message |
|------|---------|
| `4dcea2fe` | feat(git): add branch context menu with merge, rebase and push |

### Status

[OK] **Completed**


## Session 570: 右侧 dock 会话不进入左侧列表（跨重启）
<!-- trellis-session: v=2 fp=b1daa3d4721d17c0 -->

**Date**: 2026-12-16
**Task**: 右侧 dock 会话不进入左侧列表（跨重启）
**Branch**: `main`

### Summary

把「只由 dock 承载」从内存布局派生改为会话持久字段：后端 SessionEntry/ResumeCursor/SQLite 列 + SessionView.dockedOnly + sync_live_session_surfaces 命令；前端 sessionSurfaceSync 写回者 + 左侧判据唯一化 + 规范改写。

### Main Changes

- 后端：SessionEntry.docked_only / ResumeCursor 双向投影 / agent_sessions.db 幂等补列 / Registry::apply_surface_entries（相等即 no-op）/ sync_live_session_surfaces 命令注册
- 前端：SessionView.dockedOnly 类型 / isDockedOnlySession 读字段 / selectSessionSurfaceEntries 写回派生点 / sessionSurfaceSync（preRender owner）/ 删除 selectDockedOnlySessionRefs 与两处布局订阅
- 规范：state-management.md 重写 surface 判据一节；persistence-and-cache.md 与 live-sessions-state.md 补字段归属

### Git Commits

| Hash | Message |
|------|---------|
| `b59a315e` | feat(live-sessions): persist dock-only surface so docked sessions stay out of the sidebar |
| `18bc69ec` | chore(task): archive 12-16-sidebar-docked-session-persistence |

### Testing

- [OK] cargo test --lib live_sessions (226 passed) / session_store (27 passed)
- [OK] vitest 相关域 158 files / 1544 tests passed
- [OK] pnpm check:quick 31 条护栏全绿

### Status

[OK] **Completed**

### Next Steps

- 人工验收：右侧开 Agent Chat / Terminal 输入内容 → 左侧不出现 → 重启后仍不出现；中心区开会照常出现（PRD 已标注这三条只能整机验证）。
- 后续可选：`sync_live_session_surfaces` 与同文件既有 `notify()` 两种等价收尾函数可归一（非必要）。


## Session 571: console/debug 面板路径跳转与多语言统一解析
<!-- trellis-session: v=2 fp=540a44549cd54d1e -->

**Date**: 2026-12-16
**Task**: console/debug 面板路径跳转与多语言统一解析
**Branch**: `main`

### Summary

Task Console 与 Debug Console 支持路径（含行列）识别与 Cmd/Ctrl+点击跳转；三层抽象（纯解析规则数据 / quick-open 校验动作 / xterm 与 DOM 适配器），支持 Go/Java/Rust/Python/C/C++ 格式、工作区裸文件名索引匹配、工作区外绝对路径只读打开。

### Main Changes

- 新增 shared/utils/console-links 纯解析引擎与声明式规则表、xterm 适配器、ConsoleLinkText
- quick-open 新增文件索引 loader 与 ConsoleLinkSession（readFileStat/probeExternalFile 校验 + openProjectFile/openExternalReadOnlyFile）
- 后端新增 external.rs 与 read_external_file_content / probe_external_file 命令（512KiB 只读上限）
- Task Console 换用统一适配器并删除旧 consoleLinks；Debug Console 接入行内链接
- 新增 spec/frontend/console-links.md 并更新索引

### Git Commits

| Hash | Message |
|------|---------|
| `4768956` | feat(console): add console and debug path links with external read-only support |

### Testing

- [OK] cargo test common::file::external（4 passed）
- [OK] pnpm check:quick 通过（32 护栏 + 改动单测 + rust fmt/clippy）

### Status

[OK] **Completed**


## Session 572: Debug 面板优化：会话去重/删除、构建进度、Console 清理
<!-- trellis-session: v=2 fp=3fdbc077b7a324b8 -->

**Date**: 2026-12-16
**Task**: Debug 面板优化：会话去重/删除、构建进度、Console 清理
**Branch**: `main`

### Summary

Session summary was not supplied.

### Main Changes

- 同名终态会话注册时自动去重（仅 select=true 真实启动），新增 deleteSession 删除终态历史并回退选中
- 新增 buildProgressByProject 与 isProjectLaunchBusy 统一启动互斥；runNativeDebug 构建期开面板、进度条、reset:false 保留构建日志
- Debug Console 增加 Clear 按钮与 clearConsole（项目诊断 + pending + 选中会话）；DebugRunButton busy 态禁用+spinner

### Git Commits

| Hash | Message |
|------|---------|
| `2ac62eb0` | fix(agent-chat): serialize session acquisition and bind by generation CAS |

### Testing

- [OK] pnpm check:quick 通过（20 条护栏 + 改动文件单测）

### Status

[OK] **Completed**


## Session 573: 修复 Debug 会话结束后仍显示 Running（终态粘滞）
<!-- trellis-session: v=2 fp=5f48e0caf4134138 -->

**Date**: 2026-12-16
**Task**: 修复 Debug 会话结束后仍显示 Running（终态粘滞）
**Branch**: `main`

### Summary

Session summary was not supplied.

### Main Changes

- DapSession::set_status 终态粘滞并返回 bool；stopped/continued 处理器在终态后提前返回；finish_terminated 唤醒 stopped_waiters
- eventsSlice 对已终态会话忽略迟到的 running/stopped/continued/session 状态
- FakeAdapter 增加 start_terminated_on_configuration_done 快速退出夹具；补 Rust/前端回归测试与 dap-domain/state-management spec

### Git Commits

(No commits - planning session)

### Testing

- [OK] cargo test --lib dap::（174 passed）
- [OK] pnpm check:quick（32 条护栏 + 改动文件单测通过）

### Status

[OK] **Completed**


## Session 574: Debug 面板：Clear 移入标题栏 + 重复启动防护
<!-- trellis-session: v=2 fp=52059b7932120fcf -->

**Date**: 2026-12-16
**Task**: Debug 面板：Clear 移入标题栏 + 重复启动防护
**Branch**: `main`

### Summary

Session summary was not supplied.

### Main Changes

- Clear 按钮从 DebugConsolePane 独立工具条行移入 DebugPanel 标题栏（新组件 DebugConsoleClearButton）
- debugTarget 项目级单飞覆盖 preflight→构建→启动；启动忙时早退且不移除重复 beginLaunch
- 启动中隐藏旧终态会话 console；sessionId 终态→live 复用重建 record

### Git Commits

(No commits - planning session)

### Testing

- [OK] pnpm vitest run useRunActions/DebugPanel/DebugConsolePane/sessionSlice（103 passed）
- [OK] pnpm check:quick（32 条护栏 + 改动文件单测通过）

### Status

[OK] **Completed**


## Session 575: 修复 Debug 运行不退出 + 重复提交校验（纠正历史覆盖/隐藏）
<!-- trellis-session: v=2 fp=7099df0b3b2c4cc6 -->

**Date**: 2026-12-16
**Task**: 修复 Debug 运行不退出 + 重复提交校验（纠正历史覆盖/隐藏）
**Branch**: `main`

### Summary

Session summary was not supplied.

### Main Changes

- 早期终态墓碑 earlyTerminalSessionIds：terminated 事件早于会话注册到达时不再丢弃，registerSession 落终态
- 后端 finish_terminated 先 set_status/广播/wake 再清理 Delve 产物，避免 info() 快照仍 running
- debugSubmissionKey + hasLiveSubmission/hasLiveSessionForConfig 提交校验：重复提交直接拒绝且不改动现状；rerun/Java replay 先停旧 live 会话
- 撤回同名终态自动删除与启动中隐藏旧 console（不覆盖上一轮，历史保留可手动删除）

### Git Commits

(No commits - planning session)

### Testing

- [OK] cargo test --lib dap::（174 passed）
- [OK] pnpm check:quick（32 条护栏 + 改动文件单测通过）

### Status

[OK] **Completed**


## Session 576: Debug 面板优化：进度/清理/历史删除/重复提交防护/终态修复
<!-- trellis-session: v=2 fp=c0381dc7fb97e583 -->

**Date**: 2026-12-16
**Task**: Debug 面板优化：进度/清理/历史删除/重复提交防护/终态修复
**Branch**: `main`

### Summary

完成 Debug 面板优化任务：Clear 移入标题栏；启动进度条；会话历史删除；重复提交校验与早期终态墓碑修复运行不退出；后端终态粘滞与先广播后清理。

### Main Changes

- 重复提交校验（submissionKey + live configName）阻止同一目标重复运行，历史记录保留不覆盖
- 早期终态墓碑 + 后端 finish_terminated 顺序修复快速退出测试进程卡 Running
- 构建进度条、Console 清理、终态会话删除、Clear 移入标题栏

### Git Commits

| Hash | Message |
|------|---------|
| `cf1a026f` | fix(dap): make terminated status sticky and emit before cleanup |
| `26465b86` | feat(runner): improve debug panel progress, console clear, history and duplicate-submit guard |

### Testing

- [OK] cargo test --lib dap::（174 passed）
- [OK] pnpm check:quick（32 条护栏 + 改动文件单测通过）

### Status

[OK] **Completed**


## Session 577: 前端性能审计：主线程阻塞与 CPU 热点
<!-- trellis-session: v=2 fp=4275030757cd5241 -->

**Date**: 2026-12-16
**Task**: 前端性能审计：主线程阻塞与 CPU 热点
**Branch**: `main`

### Summary

审计 tauri://localhost 高 CPU：113 个同步 Rust 命令在主线程、read_file_content 无上限（红线 4）、终端 chunk 512KB 主线程 parse、agent chat 流式 markdown 全量重解析、git-status-snapshot 4 监听者 eval 放大、box-shadow 呼吸环等；产出 analysis.md + Top 修复清单

### Git Commits

(No commits - planning session)

### Status

[OK] **Completed**

### Next Steps

- 按 P0 项（read_file_content 上限 / 呼吸环合成动画）另立实现任务；补抓 11.3s 尖峰调用树


## Session 578: T1 事件分级：hover/链接高亮不进 CodeMirror 事务
<!-- trellis-session: v=2 fp=efba9c1a3ade3bc9 -->

**Date**: 2026-12-16
**Task**: T1 事件分级：hover/链接高亮不进 CodeMirror 事务
**Branch**: `main`

### Summary

useLspLinkHighlight: clearLinkHighlight 改为无高亮时 no-op（读 linkDecoField 判存在，不另存影子布尔）；断掉 mousemove→dispatch→HoverPlugin 20ms 重试→hover 请求风暴。新增 4 条回归测试（无修饰键移动 0 dispatch / 高亮后只清一次 / mouseleave 守卫）

### Git Commits

(No commits - planning session)

### Status

[OK] **Completed**

### Next Steps

- 用户实机验证（打开文件晃鼠标 CPU 是否回落）；随后做 T2 gutter 增量求值


## Session 579: T2 gutter 增量求值：推模型 + RangeSet 归并
<!-- trellis-session: v=2 fp=b4697317e84ae430 -->

**Date**: 2026-12-16
**Task**: T2 gutter 增量求值：推模型 + RangeSet 归并
**Branch**: `main`

### Summary

统一 gutter 从拉模型(linesOf+逐行markersOf O(M²))改推模型：贡献声明 dependencies + 一次 O(M) markers(state)；合并器用 StateField 快照按依赖引用缓存（无关事务 zero-work）；ComposedMarker.eq 改结构化 payloadValueEqual（去 JSON.stringify）；changeGutter / hierarchyGutterColumn 同样加 state 引用快照；测试由红转绿

### Git Commits

(No commits - planning session)

### Status

[OK] **Completed**

### Next Steps

- 用户实机验证（含测试的文件里点击/移动 CPU 下降）；随后 T3 发布合帧 + 派生统一调度


## Session 580: T3 发布合帧 + 派生请求统一调度
<!-- trellis-session: v=2 fp=461faa94d8c3c966 -->

**Date**: 2026-12-16
**Task**: T3 发布合帧 + 派生请求统一调度
**Branch**: `main`

### Summary

viewStatePublisher 改 rAF 合帧（一帧一次发布/布局读；等值不写 store/setState；隐藏 tab 不发布）；hierarchyCursorProjection 同合帧；新增 shared/utils/postEditScheduler（per-view 单定时器、按 id 排期、priority 10/20/30）统一 run codelens/blocked-lines(debouncedRefresh)、hierarchy lens、LSP didChange(lspPostEditSync 替换 lsp-client autoSync)；git-changed 驱动 blame 加 300ms 尾随防抖并与 diff 共用窗口；blame/diff/发布加 isActive 可见性门；新增/更新测试

### Git Commits

(No commits - planning session)

### Status

[OK] **Completed**

### Next Steps

- 用户实机复测四级台阶 CPU（重点阶段 4 打字/中文）；之后为 T4 评估


## Session 581: T3 发布合帧/派生调度 + WKWebView gutter 布局根因修复
<!-- trellis-session: v=2 fp=34f2cc6df02d0afd -->

**Date**: 2026-12-17
**Task**: T3 发布合帧/派生调度 + WKWebView gutter 布局根因修复
**Branch**: `main`

### Summary

T3 完成：发布合帧与派生调度收口；实机定位中文打字 CPU 70% 根因为 CM .cm-gutter min-height:100% 在 WKWebView flex 列里触发多遍布局，归零后 CPU 峰值降到 20%

### Main Changes

- T3 完成并归档：rAF 合帧发布、统一调度器、git 事件防抖+可见性门、completion 去抖、listItemMeta 去 DOM
- 新增 editor.css .cm-editor .cm-gutter { min-height: 0 !important } + gutterLayout 回归守卫
- 移除临时 dev-only devPerfBench 诊断

### Git Commits

(No commits - planning session)

### Testing

- [OK] pnpm check:quick 46 护栏通过；styles 55 测试通过

### Status

[OK] **Completed**

### Next Steps

- T4（可选）：非活动 tab 不常驻 EditorView；父任务收尾


## Session 582: T5 性能契约护栏 + T4 非活动 tab 卸载
<!-- trellis-session: v=2 fp=8b6c8a75651e47b9 -->

**Date**: 2026-12-17
**Task**: T5 性能契约护栏 + T4 非活动 tab 卸载
**Branch**: `main`

### Summary

新增 check_editor_perf_contracts 护栏与 dev 自动基准（T5 归档）；T4 实现 FileViewer 仅挂载活动 tab + EditorState history 缓存，待实机确认

### Main Changes

- T5：guard 四条判据 + guard tests；src/dev/editorPerfBench.ts + debugBridge DEV 懒加载；spec frontend/editor-performance.md + index
- T4：editorStateCache（historyField JSON）；useEditorDocSync 注入 initialState；FileViewer 条件渲染 + prune；useEditorViewSnapshot/useEditorDocSync 保存时机
- T4 测试：editorStateCache.test / FileViewer.tabs.test / FileEditor.compose undo 往返

### Git Commits

(No commits - planning session)

### Testing

- [OK] pnpm check:quick 47 护栏通过；editor/lsp/git 302 文件 2867 测试通过

### Status

[OK] **Completed**

### Next Steps

- 用户实机确认 T4（多 tab 切换/undo/内存）后归档；随后 T6/T7


## Session 583: T4 归档：非活动 tab 卸载 + EditorState 缓存
<!-- trellis-session: v=2 fp=1762e87cfaacb2a2 -->

**Date**: 2026-12-17
**Task**: T4 归档：非活动 tab 卸载 + EditorState 缓存
**Branch**: `main`

### Summary

用户实机确认多 tab 切换/undo 正常、CPU ~20%，T4 归档

### Main Changes

- T4 prd 验收项补齐；design.md 同步实现细节（peek/非破坏、contentRevision 过期判定、seenViewRef 时序）

### Git Commits

(No commits - planning session)

### Testing

- [OK] 用户实机验证：功能正常、CPU ~20%

### Status

[OK] **Completed**

### Next Steps

- T6 IPC 大载荷与主线程阻塞（P1）→ T7 渲染合成（P2）


## Session 584: T6 IPC 大载荷与主线程阻塞收口
<!-- trellis-session: v=2 fp=55c086b3464497d0 -->

**Date**: 2026-12-17
**Task**: T6 IPC 大载荷与主线程阻塞收口
**Branch**: `main`

### Summary

read_file_content 512KB 上限（红线4，超限返回元数据+空 content）；6 个同步 command 异步化；git-status-snapshot 4→1 总线；long-poll drain 去掉每 chunk 额外 terminal_drain + 64KB 切片 + 隐藏终端 pause/detach

### Main Changes

- backend: reader.rs OversizePolicy/MAX_EDITABLE_FILE_BYTES；file/project/session/lsp commands async + run_blocking_result
- frontend: shared/utils/fileLimits.ts + fileLimits; gitStatusSnapshotBus + 4 调用点迁移；drainLoop pause/resume/背压；terminalWritePipeline 抽离；TerminalViewBase 切片 + 隐藏 detach

### Git Commits

(No commits - planning session)

### Testing

- [OK] pnpm check:quick 47 护栏；cargo test common::file::reader 34；vitest editor/git/terminal/shared/styles 356 文件 3552 测试

### Status

[OK] **Completed**

### Next Steps

- T7 渲染与动画合成收口（live-dot 合成动画、GPU 默认探测、流式 markdown 节流等）


## Session 585: T7 渲染与动画合成收口
<!-- trellis-session: v=2 fp=3759f4b553872c5d -->

**Date**: 2026-12-17
**Task**: T7 渲染与动画合成收口
**Branch**: `main`

### Summary

live-dot 改 transform/opacity 伪元素环；GPU 默认开启；流式 markdown 纯文本轻量渲染；拖拽 rAF 节流；transition:all 清理；样式/单测守卫

### Main Changes

- styles: animations.css live-dot-ring 伪元素环；agent.css 7 处 transition:all 精确属性；renderPerformance.test.ts
- settings/terminal: DEFAULT_CONFIG.terminalGpuAcceleration=true + strategy ?? true + 测试
- agent-chat: MessageContent streaming 轻量分支 + MessageList/AgentChatTabView 透传 + 测试
- shared/task/terminal: rafThrottle + useDragResize/TaskConsolePanel/SplitLayout 接入 + 单测

### Git Commits

(No commits - planning session)

### Testing

- [OK] pnpm check:quick 47 护栏通过；T7 相关 suites 299 文件 3041 测试通过

### Status

[OK] **Completed**

### Next Steps

- 用户实机确认 T7 视觉（GPU 终端渲染、呼吸环、流式纯文本、拖拽）后归档 T7 与父任务；提交 T6/T7


## Session 586: T6/T7/T8 性能实现审查修复与归档收尾
<!-- trellis-session: v=2 fp=b2349950f238abc1 -->

**Date**: 2026-12-17
**Task**: T6/T7/T8 性能实现审查修复与归档收尾
**Branch**: `main`

### Summary

对 T6/T7/T8 工作区实现做规范审查并修复 7 项问题：多路复用 wake 改为集合变化才发、EmptyContent 消费方统一经 fileLimits 派生守卫、git 快照总线 handler 隔离与失败重试、reader 超限决策抽共用函数、PR 组件抽取守 component_size ratchet、LSP 常量统一、过时文档修正；check:quick 全绿后归档 T7/T8 与父任务 12-16（8/8）。

### Main Changes

- terminalDrainMultiplex: inFlightIds 快照 + sameIdSet 比对，digest 不再每片 wake IPC；pause 经集合变化唤醒剔除
- fileLimits.isOversizedFile 单一派生点；HtmlPreview/sourceContent/runner io/PR AddedFileContent 补超限守卫，AddedFileContent 抽独立组件文件
- gitStatusSnapshotBus: handler 逐个隔离 + listen 失败 1s 重试；reader.oversize_exceeds 共用决策并补矩阵测试；drain 编码溢出 warn
- 归档 12-17-perf-t8-terminal-multiplex、12-17-perf-t7-render-compositing、12-16-perf-main-thread-audit（branch=main 直落无 PR，--skip-branch-validation）

### Git Commits

(No commits - planning session)

### Testing

- [OK] pnpm check:quick 47 护栏 + tsc + clippy 全通过
- [OK] 定向 vitest（multiplex/drainLoop/gitStatusSnapshotBus/HtmlPreview/sourceContent）与 cargo 定向测试（oversize/encode）通过

### Status

[OK] **Completed**

### Next Steps

- 提交 T6/T7/T8 工作代码与未自动提交的归档文件（T8 归档目录、T6 archive 目录、journal）


## Session 587: External source navigation subtasks archived
<!-- trellis-session: v=2 fp=7b7eabf368e52151 -->

**Date**: 2026-12-18
**Task**: External source navigation subtasks archived
**Branch**: `main`

### Summary

Committed external source navigation implementation (cc0dc3bd, 77 files incl. spec updates); wrap-up pnpm check:quick 33/33 passed (check:quick does not run cargo test). Archived 4 subtasks: external-roots-registry, external-navigation-chain, quick-open-external-files, external-libraries-tree. Parent 12-17-external-source-navigation kept in planning pending manual acceptance (Go two-hop navigation, real-project Quick Open, Rust sysroot/registry, WSL/SSH real-device checks explicitly recorded as unverified).

### Git Commits

| Hash | Message |
|------|---------|
| `cc0dc3bd` | feat(lsp): 外部库源码导航（注册表探针/导航链/Quick Open/External Libraries） |

### Status

[OK] **Completed**


## Session 588: External source navigation parent task archived
<!-- trellis-session: v=2 fp=586ec315e789a085 -->

**Date**: 2026-12-18
**Task**: External source navigation parent task archived
**Branch**: `main`

### Summary

Parent task 12-17-external-source-navigation archived per user instruction (no new code changes this round; implementation landed in cc0dc3bd). Manual acceptance items remain unchecked/unverified in the archived prd: Go stdlib two-hop navigation, real-project Quick Open hits, Rust sysroot/registry opening, WSL/SSH real-device checks. Branch validation skipped: work landed directly on main without its own branch/PR, same as the four subtasks.

### Git Commits

| Hash | Message |
|------|---------|
| `cc0dc3bd` | feat(lsp): 外部库源码导航（注册表探针/导航链/Quick Open/External Libraries） |

### Status

[OK] **Completed**


## Session 589: 会话身份 env 默认清洗与边界授权
<!-- trellis-session: v=2 fp=7f7dd7711668611f -->

**Date**: 2026-12-18
**Task**: 会话身份 env 默认清洗与边界授权
**Branch**: `main`

### Summary

从第一性原理修复 Neeko 从自身终端启动时 NEEKO_SESSION_ID 等身份 env 泄漏：子进程默认剥除身份键，仅会话边界显式写入；chat 每会话进程绑定 NEEKO_SESSION_ID，opencode serve 共享进程不带身份。

### Main Changes

- 新增 common::identity_env 单一键表 + AMBIENT_KEYS；live_sessions::SESSION_ID_ENV / team identity env 改为 re-export
- LocalExecutor spawn_with/spawn_detached 与 WslExecutor 先 env_remove 身份键；PTY local/WSL 同样先清洗，本地写入顺序调整为 extra_env → 最后写会话 id
- chat adapter 新增 chat_process_env：剥掉用户 base env 里的身份键并以 NEEKO_SESSION_ID=ctx.session_id 结尾；pi_rpc/acp/deepseek 接入，opencode serve 保持无单会话身份
- 补充 identity_env / chat_process_env / executor 继承清洗测试与 agent-hooks-domain 规范段落

### Git Commits

(No commits - planning session)

### Testing

- [OK] cargo test --lib identity_env / chat_process_env / common::executor / terminal:: / agent::chat::adapter / live_sessions::wiring::hooks 均通过
- [OK] pnpm check:quick 通过（17 护栏 + rust clippy）

### Status

[OK] **Completed**

### Next Steps

- 真机确认：从带 NEEKO_SESSION_ID 的 Neeko 终端启动应用并在另一项目触发 agent-chat，确认启动终端行不再被改写；随后提交代码并归档任务


## Session 590: Agent Chat 静默预开与首条发送竞态修复（单飞获取 + 世代 CAS 绑定）
<!-- trellis-session: v=2 fp=4fbc9c218c2e31ac -->

**Date**: 2026-12-18
**Task**: Agent Chat 静默预开与首条发送竞态修复（单飞获取 + 世代 CAS 绑定）
**Branch**: `main`

### Summary

修复右侧栏 Agent Chat（侧边 dock）/选区 AI 自动发送与静默 agent_chat_open 并发造成双后端会话、绑定漂移（后台在跑但界面无运行/回复、队列永挂）

### Main Changes

- 新增 useSessionAcquisition：会话身份唯一所有者，ensureSession 单飞 + SessionToken 世代 CAS 提交 + 过期结果 cancel 回收
- useAgentSessionLifecycle 改为编排层（agent 变化 effect / 恢复目标抑制 / 静默预开包装），bindSession 改为 token 必填
- 队列发送抽 queueDispatch：await ensureSession → 带 sessionId 续聊，失败统一 fail+pause+系统消息+清 busy/streaming
- useLiveSessionActivity 加绑定守卫且只正向恢复（running/awaiting→true，failed/stopped→false，ready/unverified no-op）
- useAgentChat 事件订阅抽 useAgentEventStream（守 484 行基线），接线新会话获取参数
- 更新/新增回归测试：useSessionAcquisition、lifecycle 单飞与迟到覆盖、coordinator 等待与失败、live 正向恢复、AgentChatTabView pendingPrompt 并发回归、静态接线护栏

### Git Commits

(No commits - planning session)

### Testing

- [OK] pnpm check:quick 19/19 护栏通过（含 eslint + tsc + 改动文件单测）

### Status

[OK] **Completed**

### Next Steps

- 用户真机验证右侧栏 Agent Chat（侧边）与选区 AI 自动发送只建一条会话并正常显示运行/回复


## Session 591: 修复 Windows CI：外部库列举的路径分隔符假设（测试断言 + sibling 查找）
<!-- trellis-session: v=2 fp=1aa84c107253dd86 -->

**Date**: 2026-12-18
**Task**: 修复 Windows CI：外部库列举的路径分隔符假设（测试断言 + sibling 查找）
**Branch**: `main`

### Summary

cc0dc3bd 外部库源码导航在 Windows CI 有 6 个单测失败：5 个是测试写死 POSIX 分隔符；1 个暴露生产缺陷——partition_archive_containers 经宿主 Path 往返，Windows 上把 / 改写成 \，sibling 查找落空。已修复，未提交。

### Main Changes

- source_download.rs：新增 sources_sibling_str（文件名由 sources_sibling_of 推、目录前缀原样保留）；partition_archive_containers 改为按文件列表原串查 sibling
- external_root_list.rs 测试：新增 assert_same_paths 按路径对象比较（Path::components）；文件名用 Path::file_name；根下绝对路径用 Path::starts_with(root)
- lsp-domain.md「外部库下载入口」补第 3 条判据：sibling 按文件列表原串查找，不得经宿主 Path 重拼

### Git Commits

(No commits - planning session)

### Testing

- [OK] 新增回归 partition_looks_up_the_sources_sibling_in_the_listings_own_string_form（macOS 上先红后绿，用连续分隔符归一这一任意宿主可复现的形态）与 sources_sibling_str_preserves_input_separators_verbatim
- [OK] cargo test --lib lsp:: 448 passed；pnpm check:quick 14 条护栏全部通过
- [OK] Windows 分支本地无法执行（macOS）：原 6 个失败用例在 Windows 上是否转绿待下一次 CI 确认

### Status

[OK] **Completed**

### Next Steps

- 提交并 push 后确认 Windows CI backend-test 转绿
- 待拍板（本次未改）：is_within_registered_root 边界字符写死 /，Windows 本地项目的 jar 展开与下载源码会被门控拒绝；当前被 Maven 根探针挡在前面（sh 语法脚本在 cmd /C 下跑不出有效路径），探针修好后会暴露


## Session 592: 外部库在 Windows 本地不工作：探针 / 存在性判定 / 授权门三处 POSIX 假设一并修复
<!-- trellis-session: v=2 fp=69a7852ee32a85d1 -->

**Date**: 2026-12-19
**Task**: 外部库在 Windows 本地不工作：探针 / 存在性判定 / 授权门三处 POSIX 假设一并修复
**Branch**: `main`

### Summary

接上一轮（Session 591）。用户要求把授权门与 Maven 探针一起处理后，排查出 Windows 本地外部库整体不工作的三处同源问题：Java 与 Rust 的仓库根探针是 sh 语法脚本（Local 在 Windows 由 cmd /C 执行，输出字面量）；path_exists 对 Local 也调 POSIX 的 test；is_within_registered_root 边界字符写死 /。三处都已修，连同上一轮的 CI 修复一并未提交。

### Main Changes

- 探针：plugin/types.rs 新增 ExternalRootProbeOp::EnvOrHome { env, home_fallback } 数据形态；runner 的 Local 求值直接读宿主环境变量与主目录（resolve_env_or_home，不经 shell），WSL/SSH 由 runner 生成 POSIX 脚本；Script 探针加方言门禁（Local 无 POSIX shell 即跳过，与 git transport 的 run_git_script 同一契约）
- 插件：Java 的 Maven Repository 与 Rust 的 Cargo Registry 探针迁移到 EnvOrHome；java_sources 的 maven_repo_root 复用同一解析，MAVEN_REPO / .m2/repository 常量成为唯一来源
- 存在性判定：common/file/external.rs 抽出 probe_path_kind 并新增 probe_directory，external_roots::path_exists 改为 Local 走文件系统 API、远程走 test
- 授权门与路径拼接：新增 is_windows_style_path（盘符 / UNC，只看路径语法）；is_within_registered_root 的根边界对 Windows 风格根接受反斜杠（POSIX 根仍只认 /）；join_suffix 对 Windows 风格基路径整体归一；Local 列举的子路径逐段拼接
- 文档：lsp-domain.md 外部根注册表补契约 7（Windows 本地）并更新三栈声明 / 执行 / 护栏；command-guidelines.md 关键规则补第 7 条（脚本体方言随宿主平台）

### Git Commits

(No commits - planning session)

### Testing

- [OK] 授权门与 join_suffix 先写失败测试，在 macOS 上确认红再转绿；POSIX 根不接受反斜杠边界的安全属性有独立用例钉住
- [OK] 新增 runner 用例：resolve_env_or_home 规则、远端脚本在真实 POSIX sh 上的求值与规则一致（cfg(unix)）、Local 的 EnvOrHome 探针不经 shell、Script 探针只在有 POSIX shell 处执行、Local 端到端 probe_snapshot
- [OK] cargo test --lib lsp:: 459 passed、common::file 239 passed；pnpm check:quick 16 条护栏全部通过
- [OK] 用真实内置插件在 Local 端到端核对：Rust / Java / Go 的根与迁移前一致，816 个 Cargo 依赖条目经新存在性判定全部命中，CARGO_HOME 覆盖分支生效
- [OK] 未验证：Windows 分支本地执行不了。存在性判定与子路径拼接两处的红只在 Windows 上出现，其用例在 macOS 上修复前后都是绿的；是否转绿待下一次 CI

### Status

[OK] **Completed**

### Next Steps

- 提交并 push 后确认 Windows CI backend-test：上一轮的 6 个失败用例与本轮新增用例
- 在 Windows 上人工验证一次 External Libraries：根是否出现、jar 能否展开、下载源码是否可用


## Session 593: 终端可见性策略：隐藏终端无损消费（切 tab 内容重叠回归）
<!-- trellis-session: v=2 fp=628bed95bf3b481c -->

**Date**: 2026-12-19
**Task**: 终端可见性策略：隐藏终端无损消费（切 tab 内容重叠回归）
**Branch**: `main`

### Summary

T6（8d100c3e）把切走 tab 当作暂停消费+分离态，agent TUI 差量重绘丢字节后屏幕永久错位；同尺寸 TIOCSWINSZ 无 SIGWINCH 无法自愈。按第一性原理收敛为「可见性只调时延、不动字节完整性」：hide/show 取代 pause/resume，后端按时延预算批放行，全局循环退避重试。

### Main Changes

- 前端：terminalDrainMultiplex 新增 TerminalDrainControl（hide/show、请求带 backgroundIds、标记变化也 wake、拉取失败退避重试）；TerminalViewBase cleanup/attach 改调 hide/show，删除切 tab 时的 detach；drainLoop 删除通用 pause/resume
- 后端：drain.rs 新增 BACKGROUND_FLUSH_DELAY/BYTES 与 DrainBuffer.oldest，wait_drain_multi 按后台标记批放行并在到期时自查；router/commands 的 terminal_drain_wait_multi 增 background_ids
- spec：concurrency-guidelines 新增「终端可见性策略」场景；state-management 分离态契约处加「切走 tab ≠ 关 tab」；Cargo.toml 增 tokio test-util dev-feature（暂停时钟单测，Cargo.lock 未变）

### Git Commits

| Hash | Message |
|------|---------|
| `b5cc26aa` | fix(terminal): stop tab visibility from costing output, sessions or WebGL contexts |

### Testing

- [OK] cargo test --lib -- common::terminal::drain terminal::router：38 条，并行 5 轮稳定
- [OK] vitest terminal + drainLoop + task：31 文件 269 条；TerminalViewBase.hiddenDrain 回归 3 条先红后绿
- [OK] pnpm check:quick：32/32 护栏通过

### Status

[OK] **Completed**

### Next Steps

- 用户实机验证：agent TUI 运行中切走 ≥3 分钟再切回，屏幕一致且实时
- 后续候选项（design.md §6）已由 12-19-terminal-reattach-repaint-selfheal 落地（会话 594）


## Session 594: 终端接回整屏重绘 knock · 单 effect 拆分 · WebGL 暖集 · stall 哨兵非破坏化
<!-- trellis-session: v=2 fp=cf954d89c4d66b61 -->

**Date**: 2026-12-19
**Task**: 终端接回整屏重绘 knock · 单 effect 拆分 · WebGL 暖集 · stall 哨兵非破坏化
**Branch**: `main`

### Summary

12-19-terminal-hidden-lossless-drain 的四项后续整改全部落地（任务 12-19-terminal-reattach-repaint-selfheal）：接回后台会话由后端 SIGWINCH 双跳逼 TUI 整屏重绘；TerminalViewBase 生命周期 effect 只认会话身份；切走的终端 GL 进 LRU 暖集；写流水线 stall 改两窗口判定且只重建模拟器、不杀 PTY。与上一任务的改动合并提交，待用户实机验证。

### Main Changes

- 后端 repaint.rs：RepaintKnocks 登记表（裁决与下发同临界区、RAII 摘登记）+ run_repaint_knock；router.repaint_session / resize_session 吸收同尺寸 resize；新命令 repaint_terminal_session
- 前端 sessionAttach.ts：repaintLiveSession（VITE_TERMINAL_REPAINT_KNOCK=0 降级），attachLiveSession 接入
- TerminalViewBase：字体同步独立 effect（依赖含 rebuildCount）、onSessionCreated 读 ref；创建分支抽到 terminalEmulator.ts（createTerminalEmulator / bindEmulator / rebuildTerminalEmulator），505 → 473 行
- terminalWritePipeline：连续两个 TERMINAL_WRITE_STALL_MS 窗口无回调才上报，上报后按同节奏续报；terminalCache 三条销毁路径停哨兵
- shared/utils/terminal.ts + webglRecovery.ts：hideWebglRenderer / showWebglRenderer、WEBGL_WARM_CAPACITY=3 的 LRU 暖集、隐藏期上下文丢失只挂起、safeDisposeTerminal 摘除并释放 GL
- spec：backend/concurrency-guidelines 新增「接回既有会话的整屏重绘 knock」；frontend/api-layer 新增「终端模拟器生命周期」；frontend/state-management 关闭确认契约处加两条指针

### Git Commits

| Hash | Message |
|------|---------|
| `b5cc26aa` | fix(terminal): stop tab visibility from costing output, sessions or WebGL contexts |

### Testing

- [OK] cargo test --lib（common::terminal / terminal:: / app::session_lifecycle / live_sessions / agent::team）874 条通过；cargo fmt --check 与 cargo clippy --all-targets -D warnings 干净
- [OK] vitest：terminal 套件 + 渲染器/恢复/LRU 共 32 文件 342 条通过（新增 repaint 9、router 2、sessionAttach 7、effectSplit 2、pipeline 5、terminalEmulator 6、stallRebuild 2、terminalCache 3、暖集 7、LRU 4 等）
- [OK] pnpm check:quick：34/34 护栏通过 + 改动文件单测通过（首轮 lint_fe 报 9 处 import 顺序/未用参数等风格错与 1 处类型错，均已修复）

### Status

[OK] **Completed**

### Next Steps

- 实机验证（用户）：① 接回后台运行的 agent TUI，屏幕一致、闪烁可接受（否则用 VITE_TERMINAL_REPAINT_KNOCK=0 对比）；② 来回切 3–4 个 GPU 终端 tab，切回无空白帧/乱码；③ agent 跑任务时合盖睡醒，会话不被重建
- knock 的 40/80ms 间隔与暖集容量 3 是估算值：实机反馈后如有问题另立任务调整；提交时 pre-commit 34 条护栏通过，全量 cargo test / pnpm test 由 pre-push 与 CI 兜底


## Session 595: 修复补全坐标越界：去掉源级去抖，改用 autocompletion activateOnTypingDelay
<!-- trellis-session: v=2 fp=38aacda4248deef0 -->

**Date**: 2026-12-19
**Task**: 修复补全坐标越界：去掉源级去抖，改用 autocompletion activateOnTypingDelay
**Branch**: `main`

### Summary

新建文件后连续输入时 [Frontend Error] Position N out of range：LSP completion source 内的自持去抖让 CompletionContext 快照滞后于发请求时的文档，服务器按新文档返回 range、completionResultRange 按旧文档换算越界。改由 autocompletion 原生 activateOnTypingDelay=120 承担停顿延迟，并补端到端回归测试。

### Main Changes

- lspCompletionInfoRenderer：删除源级 debounce 包装，COMPLETION_DEBOUNCE_MS 直接传给 autocompletion({ activateOnTypingDelay })
- 删除 lspCompletionDebounce.ts 并同步 check_editor_perf_contracts TIMER_ALLOWLIST
- 重写 lspCompletionTypingPath 测试，新增 lspCompletionCoordinateAlignment 真实 CM/LSP 端到端回归（复现 Position 16 out of range）
- spec：editor-performance §2 与 lsp-domain §7 记录补全坐标基准契约

### Git Commits

(No commits - planning session)

### Testing

- [OK] TDD Red→Green：lspCompletionCoordinateAlignment 复现原始 RangeError，修复后通过
- [OK] pnpm check:quick 全绿：47/47 护栏 + 改动文件单测（4 个 completion 测试文件 53 条通过）

### Status

[OK] **Completed**

### Next Steps

- 未提交：等待用户实机验证新建 Go 文件连续输入补全无 [Frontend Error]


## Session 596: 修复 DAP 调试会话在适配器退出/连接断开时卡 running
<!-- trellis-session: v=2 fp=bb6fd9c69159ff81 -->

**Date**: 2026-12-19
**Task**: 修复 DAP 调试会话在适配器退出/连接断开时卡 running
**Branch**: `main`

### Summary

Go 单测 Debug 启动成功后，若适配器/连接未发送 terminated 或 EOF，会话会长期停在 running，Stop 还可能等待 disconnect 30 秒。将适配器子进程自然退出接入会话终态，EOF 立即失败 pending 请求，Stop 对 disconnect 限时，并先广播终态再清理进程。

### Main Changes

- ProcessGuard 增加自然退出通知；DapSession 订阅后走幂等 finish_terminated
- DapClient EOF/read error 立即失败并清理 pending 请求，超时移除对应请求
- DapSession::stop 的 disconnect 限时 2 秒，终态事件先广播再清理适配器
- dap-domain spec 补充 §2.16 适配器退出与连接断开收敛契约

### Git Commits

| Hash | Message |
|------|---------|
| `764a598e` | fix(dap): converge sessions when adapter exits or disconnects |

### Testing

- [OK] cargo test --lib：4009 passed / 11 ignored
- [OK] 前端 debug store 测试：41 passed
- [OK] cargo fmt --check 与 pnpm check:quick 16/16 护栏通过

### Status

[OK] **Completed**

### Next Steps

- 实机复测 Go 单测 Debug 自然结束与无响应适配器 Stop 场景


## Session 597: opencode 2.x 多 tab 会话列表兼容（T5 验收与文档收尾）
<!-- trellis-session: v=2 fp=d7cb9f823bb2f62f -->

**Date**: 2026-12-21
**Task**: opencode 2.x 多 tab 会话列表兼容（T5 验收与文档收尾）
**Branch**: `main`

### Summary

opencode 2.x 多 tab 兼容全量落地（T1–T5）：一个 PTY 一行、tab 状态聚合与 active 标题投影、--standalone 探测注入与多 tab 语义事件；真机隔离验收采集 7 条实际模板 POST 并通过 fail-open 验证，check:quick 18/18 护栏通过。

### Main Changes

- T4 多 tab：新增 TabState / SessionEntry.tabs / active_tab / line_ended；evidence::aggregate_states 聚合优先级；Registry::report_tab_event 与 report_authoritative_tab；refresh_line_projection 唯一行级投影写点与行终态守卫
- T2 事件键与模板：ingest/event.rs 新增 turn_started/session_viewed/session_renamed/session_deleted 常量；neeko-opencode-status-v2.js 订阅 session.viewed/renamed、session.deleted 上报、兼容 2.1.4 session.created 字段，保留 fail-open
- T3 归属路径 A：agent/probing.rs HELP_GATED_FLAGS 数据表 + 2s help 探测；AgentManager OnceCell 缓存并注入 --standalone；list_agents/get_agent_config 确保探测、boot 后台预热
- T4 切片 C：wiring/hooks.rs tab 事件/权威信号分派与按目标 tab 的 Prompt/缓存回落；Registry::report 在 tabs 模式拒绝非 User 标题绕行投影
- 文档与验收：live-sessions-state.md §15、session-title-domain.md §8、agent-hooks-domain.md 新场景章节、agent-chat-transports.md §0.2 补充；acceptance.md 与 research/acceptance-assets/；回写 prd.md AC、design.md Q1–Q5、implement.md T5 清单

### Git Commits

(No commits - planning session)

### Testing

- [OK] [OK] cargo test --lib live_sessions：265 passed
- [OK] [OK] cargo test --lib agent::hooks::templates：17 passed；agent::builtin：16 passed；agent::manager：46 passed
- [OK] [OK] pnpm check:quick：18/18 护栏通过（fmt + clippy --all-targets 全绿）
- [OK] [OK] 真机隔离验收（acceptance.md）：opencode 2.1.4 --standalone + 实际模板采集 7 条 POST（token_ok 全 true、hints 正确）；AC7 N/A（Q4 只做 A）

### Status

[OK] **Completed**

### Next Steps

- 用户 review 后自行提交；发布注意：模板（T2）与后端 tab 路由（T4）必须同版本合入/回滚，T3（--standalone 探测注入）可独立回滚


## Session 598: opencode 多 tab 收尾：高内聚/低耦合重构与独立验证
<!-- trellis-session: v=2 fp=9330b9b5a30172de -->

**Date**: 2026-12-21
**Task**: opencode 多 tab 收尾：高内聚/低耦合重构与独立验证
**Branch**: `main`

### Summary

对 12-21 的未提交改动做高内聚/低耦合/可扩展性重构：路由收口进注册表、FlagProbeCache 与 EvidenceCursor 抽出、探测并发化、title_target 免克隆、JS fail-open 加固；独立验证子代理发现 report_authoritative 缺 tabs 守卫（Major）并修复；补 3 条用例（含 2 条变异验证）。

### Main Changes

- live_sessions/registry.rs：route_tab 外壳 + report_authoritative_signal 路由收口 + title_target 窄接口；report_authoritative 补 tabs 守卫（并发窗口兜底）
- live_sessions/evidence.rs：EvidenceCursor 合成 state/observations/turn；end_line_with_tabs 透传 declared source
- agent/probing.rs：FlagProbeCache + spec_for 唯一查表点 + probe_with_timeout 并发（join_all）
- agent/manager.rs：flag_probe 改持 Arc<FlagProbeCache>，ensure_probed_flags 已完成时早退
- templates/neeko-opencode-status-v2.js：sessionField 加 800ms 超时、resolveSessionMeta 并行回查

### Git Commits

| Hash | Message |
|------|---------|
| `d99ba5a6` | feat(agent): inject help-gated CLI flags from a --help probe |
| `86821fb4` | feat(live-sessions): aggregate opencode tabs into one sidebar row |
| `d858c1b1` | docs(spec): record opencode multi-tab live-session contracts |

### Testing

- [OK] [OK] cargo test --lib：4090 passed / 11 ignored
- [OK] [OK] cargo clippy --lib --tests：0 warning；cargo fmt --check：clean
- [OK] [OK] pnpm check:quick：18/18 护栏通过
- [OK] [OK] 变异验证：去掉并发 ⇒ probes_run_concurrently 红；去掉 tabs 守卫 ⇒ report_authoritative_cannot_bypass 红

### Status

[OK] **Completed**

### Next Steps

- 发布注意：模板（T2）与后端 tab 路由（T4）必须同版本合入/回滚；T3（--standalone 探测）可独立回滚


## Session 599: Files 右键菜单新建项置顶 + 新建文件自动在编辑器打开
<!-- trellis-session: v=2 fp=b185342426e75302 -->

**Date**: 2026-12-21
**Task**: Files 右键菜单新建项置顶 + 新建文件自动在编辑器打开
**Branch**: `main`

### Summary

Session summary was not supplied.

### Git Commits

| Hash | Message |
|------|---------|
| `7093451d` | chore: record journal |

### Status

[OK] **Completed**


## Session 600: Agent-Chat 气泡长词换行 + 流式自动跟随滚动
<!-- trellis-session: v=2 fp=31fff6d6f92103cb -->

**Date**: 2026-12-21
**Task**: Agent-Chat 气泡长词换行 + 流式自动跟随滚动
**Branch**: `main`

### Summary

Session summary was not supplied.

### Git Commits

| Hash | Message |
|------|---------|
| `6632076f` | chore: release v1.0.18 |

### Status

[OK] **Completed**


## Session 601: Agent-Chat 工具卡片标题显示路径（pi 共用 tool_title）+ edit 走 unified patch
<!-- trellis-session: v=2 fp=f10f9044ea8ba7d0 -->

**Date**: 2026-12-21
**Task**: Agent-Chat 工具卡片标题显示路径（pi 共用 tool_title）+ edit 走 unified patch
**Branch**: `main`

### Summary

Session summary was not supplied.

### Git Commits

| Hash | Message |
|------|---------|
| `ea1324bb` | chore: record journal |

### Status

[OK] **Completed**


## Session 602: Agent-Chat 历史模型恢复精确匹配 + 余额错误提示与 prompt 重试
<!-- trellis-session: v=2 fp=8fbef5643f69a399 -->

**Date**: 2026-12-21
**Task**: Agent-Chat 历史模型恢复精确匹配 + 余额错误提示与 prompt 重试
**Branch**: `main`

### Summary

Session summary was not supplied.

### Git Commits

| Hash | Message |
|------|---------|
| `f9dec177` | chore: record journal |

### Status

[OK] **Completed**


## Session 603: Agent-Chat 默认 Agent 沿用项目首选并记忆聊天内切换
<!-- trellis-session: v=2 fp=8faab13f9777ae11 -->

**Date**: 2026-12-21
**Task**: Agent-Chat 默认 Agent 沿用项目首选并记忆聊天内切换
**Branch**: `main`

### Summary

Session summary was not supplied.

### Git Commits

| Hash | Message |
|------|---------|
| `22888b48` | chore: record journal |

### Status

[OK] **Completed**


## Session 604: 整理 Agent-Chat 改动：抽纯函数、去 store 直连、Rust 共享工具去重
<!-- trellis-session: v=2 fp=90f32a1c8b0a9324 -->

**Date**: 2026-12-21
**Task**: 整理 Agent-Chat 改动：抽纯函数、去 store 直连、Rust 共享工具去重
**Branch**: `main`

### Summary

Session summary was not supplied.

### Git Commits

| Hash | Message |
|------|---------|
| `9c9747a3` | chore: record journal |

### Status

[OK] **Completed**


## Session 605: Tasks 面板铺满中心区（可最大化/还原）
<!-- trellis-session: v=2 fp=d9b9857bf02edcf5 -->

**Date**: 2026-12-22
**Task**: Tasks 面板铺满中心区（可最大化/还原）
**Branch**: `main`

### Summary

新增共享偏好 tasksMaximizedPreference（严格 true 解析 + 容错读写 + 内存快照）与 useTasksMaximizedPreference（useSyncExternalStore）；AppCenter 用 tasksOwnsCenter = tasksActive && (maximized || !hasRealContent) 与 tasksInSplit（排除铺满，避免双挂）合成唯一全宽判据，ProjectView 保持挂载、分栏比例 storage 未动；TasksPanelWrapper/TasksPanel 注入 maximized/canMaximize/onToggleMaximize；TasksPanelHeader identity 区加 Maximize2/Minimize2 图标按钮（仅 canMaximize 时渲染）。测试覆盖四态矩阵、单实例、非默认分栏比例恢复、storage 写失败仍可交互、hasRealContent 翻转保持偏好。check:quick 全绿（19 护栏）。同步 spec：修正 CenterViewFrame 不存在的漂移、新增「中心区铺满类偏好的几何排他性」与「机器级呈现偏好共享快照」两节。

### Git Commits

(No commits - planning session)

### Status

[OK] **Completed**


## Session 606: Tasks 面板铺满中心区（可最大化/还原）+ 偏好原语与几何判据去重
<!-- trellis-session: v=2 fp=b51aa74be84dc07d -->

**Date**: 2026-12-22
**Task**: Tasks 面板铺满中心区（可最大化/还原）+ 偏好原语与几何判据去重
**Branch**: `main`

### Summary

Tasks 面板新增「铺满中心区 / 还原」：header identity 区 Maximize2/Minimize2 图标按钮，偏好存 localStorage（neeko.work-items.maximized），跨重挂与视图切换保持。几何判据收成 centerGeometryOf() 纯函数（tasksOwnsCenter / tasksInSplit 互斥，8 组合穷举测试）；还原复用用户拖好的中心分栏比例。顺带把交付过程中暴露的四处重复收敛：两份逐行相同的布尔偏好读写 -> createBooleanPreference()；两份相同的订阅实现 -> createBooleanPreferenceHook()；PreferenceStorage/ViewStorage 两份接口 + localStorageOrNull 三条导出路径 -> shared/utils/preferenceStorage.ts；布局 props 四份 -> TasksLayoutProps；同一面板内 4 份图标按钮类串 -> ui/IconButton。去重同时修掉 useGithubProviderPreference 缺内存快照的潜在缺陷（storage 被禁时按钮可见但点了没反应）。pnpm check:quick 19 护栏全绿，14 个相关测试文件 / 147 用例通过。

### Git Commits

| Hash | Message |
|------|---------|
| `f1c1b88a` | feat(work-items): let Tasks fill the center area, and dedupe the preference primitives |
| `8d4e1991` | docs(spec): record center-area geometry and the preference primitives |

### Status

[OK] **Completed**


## Session 607: feat(lsp): workspace symbol channel + JDK source URI identity
<!-- trellis-session: v=2 fp=f09e321711fa01bb -->

**Date**: 2026-12-22
**Task**: feat(lsp): workspace symbol channel + JDK source URI identity
**Branch**: `main`

### Summary

为 Java JDK 外部源码补齐 LSP 文档 URI 身份，并新增 workspace/symbol 专用安全通道（preauth + 2MiB + 64 URI 上限）。

### Main Changes

- 新增 lsp_workspace_symbols 专用命令：workspace/symbol 响应提取、无 range 跳过、不同 URI ≤64、符号数 ≤200、truncated、原始响应 2MiB 预算、preauth 记账
- 新增 resolveJdtUriForSource：JDK 缓存路径 → jdt FileRef → workspace/symbol 类名查询 → FileRef 精确唯一匹配；零/多义/非 JDK/失败返回 null
- openExternalReadOnlyFile 支持 virtualUri（新 tab 写入 / 已有 rawless tab 补写）；FileViewer 透传 virtualUri
- 新增 editor/utils/lspDocumentUri 三态单点；useLspClient 与 useLspNavigation 共用，rawless jdt:/ 不再 acquire client / claim / probe

### Git Commits

(No commits - planning session)

### Testing

- [OK] cargo test --lib: 4101 passed（lsp::workspace_symbol 8 项）
- [OK] pnpm test:fe: 10008 passed（新增 jdtUriResolver 5 / lspDocumentUri 4，扩展 openExternalFile / FileViewer / useExternalLibrariesTree）
- [OK] pnpm check:quick: 30/30 护栏 + eslint/tsc/fmt/clippy 全绿

### Status

[OK] **Completed**

### Next Steps

- 真机验证 jdtls workspace/symbol 对 JDK 类是否返回可精确匹配的 jdt:// URI；若不可匹配，按 implement.md 风险门回到规划复核
- 子任务 12-22-workspace-symbol-search 依赖本任务的命令/DTO/preauth 契约，可开始


## Session 608: feat(symbol-nav): workspace symbol search palette + Go to Symbol
<!-- trellis-session: v=2 fp=cea256ebe0e9a1bc -->

**Date**: 2026-12-22
**Task**: feat(symbol-nav): workspace symbol search palette + Go to Symbol
**Branch**: `main`

### Summary

在编辑器内新增 Go to Symbol（Ctrl+T）跨文件符号搜索，复用 workspace/symbol 专用通道与统一导航链。

### Main Changes

- symbolNavStore 新增 workspaceSymbols 模式：200ms 去抖、空 query 不发 IPC、代次+query 双重货币性丢弃迟到响应、truncated 透传、confirm 统一走注入导航端口
- SymbolNavPalette 增加搜索占位/空态/截断提示；shortcutRegistry 新增 gotoSymbol（Ctrl+T）+ IDEA 预设；lspKeymapAssembly/useLspNavigation 注入 runGotoSymbol
- 修复复核问题：缺参早退收 loading、缺导航端口不退回 openProjectFile、keymap 真实按键用例、GLOBAL_ACTION_IDS 回归钉、enforce_response_bytes 文案补 workspace/symbol

### Git Commits

(No commits - planning session)

### Testing

- [OK] pnpm test:fe: 10023 passed（新增 workspaceSymbols store 7 / palette 2，扩展 shortcut + keymap）
- [OK] pnpm check:quick: 32/32 护栏 + eslint/tsc/fmt/clippy 全绿

### Status

[OK] **Completed**

### Next Steps

- 真机验证 Java/Go/Rust 真实 workspace-symbol 结果集与外部库覆盖
- 子任务 12-22-locate-external-current-file 可开始


## Session 609: fix(file): unify workspace/external tab-switch auto-locate ordering
<!-- trellis-session: v=2 fp=fce4ac2151e0aad6 -->

**Date**: 2026-12-22
**Task**: fix(file): unify workspace/external tab-switch auto-locate ordering
**Branch**: `main`

### Summary

修复点击编辑器 tab 切换工作区文件时自动定位被面板外点击清选中覆盖的问题，使工作区与外部树切 tab 定位语义一致。

### Main Changes

- usePanelDeselect 的 document 点击监听改为捕获阶段：先清旧选中，再由 React 18 离散事件同步 flush 的自动定位 effect 落下
- 新增回归：UsePanelDeselect 顺序用例（变异验证退回冒泡必红）；FilesPanelWrapper wiring 切 tab 定位用例改断言 data-selected

### Git Commits

(No commits - planning session)

### Testing

- [OK] pnpm vitest run src/features/file src/app/dock/wrappers/__tests__/FilesPanelWrapper.wiring.test.tsx: 23 files / 236 tests passed
- [OK] pnpm check:quick: 32/32 护栏 + eslint/tsc/fmt/clippy 全绿

### Status

[OK] **Completed**

### Next Steps

- 真机验证工作区/外部文件切 tab 自动定位行为一致


## Session 610: feat(file): locate current file in External Libraries and unify tab-switch auto-locate
<!-- trellis-session: v=2 fp=145f420e3903aaa0 -->

**Date**: 2026-12-23
**Task**: feat(file): locate current file in External Libraries and unify tab-switch auto-locate
**Branch**: `main`

### Summary

完成 12-22-locate-external-current-file：结构化定位目标（workspace/external-fs/external-archive）、归档 locator 贯穿 tab、外部树 ensureExpanded 定位、工作区/外部统一分派与捕获阶段清选中；独立复核发现 4 项 Block 已修复并补回归。

### Main Changes

- editorStore.mergeTabData file 分支保留/写入 origin 与 externalArchive；openExternalReadOnlyFile 单次 patch 补写
- externalLibraryTree：archiveNodeId/pathChain/rootContains/languageId 优先/去 meta.has 门控/归档节点锚定可见 archivePath；useExternalLibrariesTree.locate 展开后校验 getMeta
- useFilesPanelLocate 目标值签名去重 + locateSignal；usePanelDeselect 改捕获阶段解决 React 18 离散事件顺序
- 重构：useExternalTreeExpansion 单 effect 同步 ref + applyExpanded/cacheChildren；symbolNavStore 收敛 openPaletteState/MAX_VISIBLE_ITEMS/workspace 搜索货币性 helper；SymbolNavPalette MODE_COPY

### Git Commits

(No commits - planning session)

### Testing

- [OK] 相关 25 文件 / 342 用例通过；全量 related 362 文件 / 3618 用例通过（4 个 worker 启动超时文件单独重跑 33 用例通过）；check:quick 32/32 护栏全绿

### Status

[OK] **Completed**

### Next Steps

- 父任务 12-22-editor-navigation-external-libraries 最终集成检查与归档


## Session 611: chore(task): complete editor external navigation parent integration check
<!-- trellis-session: v=2 fp=3e83b32ad691e2ea -->

**Date**: 2026-12-23
**Task**: chore(task): complete editor external navigation parent integration check
**Branch**: `main`

### Summary

父任务 12-22-editor-navigation-external-libraries 集成检查通过（trellis-check 独立复核无阻断项）：三个子任务均已归档，JDK URI 链、workspace symbol 专用 IPC/preauth、Locate 三域分派与红线全部闭合。

### Main Changes

- 更新父 PRD AC 勾选与完成总结（含已知限制与真机待确认项）
- 补充 state-management.md mergeTabData file 字段登记示例（virtualUri/origin/externalArchive）

### Git Commits

(No commits - planning session)

### Testing

- [OK] cargo test --lib lsp:: 469 passed；定向前端 18 文件 255 passed；check:quick 32/32 护栏 + eslint/tsc/fmt/clippy 全绿

### Status

[OK] **Completed**

### Next Steps

- 无（父任务归档）；真机待确认项：Go/Rust 外部与 JDK/Maven 归档 Locate、真实 LSP server 符号搜索覆盖


## Session 612: 注释翻译渐进式分段产出与翻译中占位收尾
<!-- trellis-session: v=2 fp=d815a75463d18d41 -->

**Date**: 2026-12-23
**Task**: 注释翻译渐进式分段产出与翻译中占位收尾
**Branch**: `main`

### Summary

完成子任务 12-23-01：注释翻译从整文件一次性返回改为按注释组渐进产出，未完成组在编辑器内显示骨架加载动画；pnpm check:quick 通过后归档任务并同步 spec。

### Main Changes

- 引擎 translateSegments 支持 groupKey 组内凑批、缓存命中先产出、strict 重试后只产出最终 SegmentOutcome、cacheOnly 零 turn 调用
- 控制器 runCommentTranslation 增加 onUpdate 渐进推送、pending 条目生成/替换/清理、onlyGroups 与 rangeLines 的 scoped 合并（保留作用域外 entries）
- 渲染层新增 PendingWidget（below/inline 骨架条）与 hover「翻译中…」提示，editor.css 增加 shimmer 关键帧并尊重 prefers-reduced-motion
- hook 拆分：useCommentTranslationRunner（状态机/并发与代次守卫）+ commentTranslationExecute（执行编排）+ commentTranslationState（纯状态迁移），useCommentTranslateActions 降为动作门面
- 共享类型与默认值收敛到 comment/commentTypes.ts；详细「为什么」注释迁入 .trellis/spec/frontend/comment-translation.md

### Git Commits

| Hash | Message |
|------|---------|
| `a0c550f9` | feat(editor): stream comment translations per group with pending placeholders |
| `a73a6712` | docs(spec): record progressive comment translation contracts |

### Testing

- [OK] pnpm check:quick 全绿：21 条护栏 0 违规 + 改动文件单测通过（translateSegments / useCommentTranslation / commentDecorations / commentView / stylesWiring / useCommentTranslateActions / commentTranslationState）

### Status

[OK] **Completed**

### Next Steps

- 父任务 12-23-comment-translation-ux 剩余 3 个子任务：02 译文缓存恢复、03 失败诊断详情、04 选区弹窗入口


## Session 613: 注释译文缓存恢复（切 tab / 重开文件 / 重启）
<!-- trellis-session: v=2 fp=ba60bd9796e143ad -->

**Date**: 2026-12-24
**Task**: 注释译文缓存恢复（切 tab / 重开文件 / 重启）
**Branch**: `main`

### Summary

完成子任务 12-23-02：编辑器视图就绪后自动走 cache-only 恢复已有注释译文，零模型调用并恢复头部统计；恢复结果受代次、视图身份/销毁与文档身份守卫，不覆盖新结果或既有 entries。

### Main Changes

- editorViews 新增视图创建订阅/通知，useEditorViewSnapshot.handleCreateEditor 末尾发出（不挂 Rename 重绑）
- 新增 useCommentCacheRestore：每视图只触发一次恢复，挂载已就绪与视图后创建均覆盖，StrictMode/重复通知幂等
- useCommentTranslationRunner：cacheOnly 不渐进推送、空命中不覆盖 entries，isCurrent 增加视图引用/销毁与文档身份守卫并暴露 isBusy
- 补充 editorViews / useEditorViewSnapshot / useCommentTranslation / useCommentTranslateRestore 测试并做变异验证；同步 comment-translation spec 恢复契约

### Git Commits

| Hash | Message |
|------|---------|
| `e38839c` | feat(editor): restore cached comment translations when editor view becomes ready |
| `f3d8c90` | docs(spec): record comment translation cache restore contracts |

### Testing

- [OK] pnpm check:quick 全绿：19 条护栏 0 违规 + eslint/tsc + 改动文件单测（useCommentTranslateRestore 10 条等）

### Status

[OK] **Completed**

### Next Steps

- 父任务 12-23-comment-translation-ux 剩余子任务：03 失败诊断详情、04 选区翻译入口


## Session 614: 注释翻译失败诊断详情
<!-- trellis-session: v=2 fp=8b4d2bd66ae5a7f7 -->

**Date**: 2026-12-24
**Task**: 注释翻译失败诊断详情
**Branch**: `main`

### Summary

完成子任务 12-23-03：注释翻译失败时保留结构化诊断详情（原文/类型/原因/截断原始响应/attempts/错误栈）与运行上下文，头部提供失败详情入口与可复制对话框，并输出结构化控制台日志。

### Main Changes

- 新增 failureDetails 纯类型/截断与 commentTranslationDiagnostics（build/format/log）；引擎以 failuresByAddress 单事实源派生旧 failure 字段与 outcomes，strict 重试成功清空、重试抛错保留 validation
- 控制器映射 failures 到 groupKey/行范围（同 address 多组各一条），保留 failureReasons/failureKinds/failedAddresses 与 chip 重试/transport 通知
- 状态只存 failureReport 一份（开始翻译清空、cacheOnly 不覆盖），新增 CommentTranslationFailureEntry/Dialog（上下文+逐条卡片，复制全部/单条走 useCopyToClipboard 并反馈成功/失败），按钮拆出失败入口与共享图标样式

### Git Commits

| Hash | Message |
|------|---------|
| `49a7fce` | feat(editor): surface comment translation failure diagnostics |
| `4cc4307` | docs(spec): record comment translation failure diagnostics contracts |

### Testing

- [OK] pnpm check:quick 全绿：19 条护栏 0 违规 + eslint/tsc + 改动文件单测（failureDetails / translateSegments / useCommentTranslation / diagnostics / 状态机 / 对话框 / 按钮）

### Status

[OK] **Completed**

### Next Steps

- 父任务 12-23-comment-translation-ux 剩余子任务：04 选区弹窗新增选区注释翻译


## Session 615: 选区弹窗新增选区注释翻译
<!-- trellis-session: v=2 fp=7d1c07111edc0295 -->

**Date**: 2026-12-24
**Task**: 选区弹窗新增选区注释翻译
**Branch**: `main`

### Summary

完成子任务 12-23-04：选区工具条胶囊与展开面板新增「翻译」入口，经按 EditorView 匹配的控制器注册表复用头部共享的 useCommentTranslateActions 实例，只翻译与选区行范围相交的注释组并与选区外译文合并，复用渐进 pending 与段缓存，同步更新 spec 与护栏。

### Main Changes

- 新增 commentTranslationControllerRegistry（{current} 引用晚绑定、按 view 隔离、最后一次注册生效）并在 useCommentTranslateActions 注册共享控制器、暴露 isRunning
- useSelectionAiController 新增 onTranslateSelection（无选区/无视图/不支持/运行中同步错误；成功立即清选区关面板归还焦点；零注释/竞争运行中/失败经 notify）
- useFileEditorState/FileEditor 透传 editorViewRef；FileEditorView 计算 canTranslateSelection 门控并下传 SelectionToolbar
- SelectionAiTrigger/SelectionAiPanel/SelectionToolbar 接入共享 SelectionTranslateButton（canTranslateSelection=false 不渲染，busy 禁用，面板内联错误，胶囊 notify）
- 新增 registry/控制器/组件/端到端/分屏测试与 entryWiring 静态接线断言；同步 comment-translation spec

### Git Commits

(No commits - planning session)

### Testing

- [OK] pnpm check:quick 全绿：19 条护栏 0 违规 + eslint/tsc + 改动文件单测（107 文件 1088 用例）
- [OK] 定向单测：registry 5、useCommentTranslateActions 24、useSelectionAiController 13、SelectionAiPanel/Trigger/Toolbar 及 entryWiring 全通过

### Status

[OK] **Completed**

### Next Steps

- 父任务 12-23-comment-translation-ux 4/4 子任务已完成，可做集成验收后归档
- 当前代码改动未提交（待用户确认后提交）


## Session 616: 归档父任务：注释翻译体验优化（渐进/缓存/诊断/选区）
<!-- trellis-session: v=2 fp=8e74e7052f0dbe8a -->

**Date**: 2026-12-24
**Task**: 归档父任务：注释翻译体验优化（渐进/缓存/诊断/选区）
**Branch**: `main`

### Summary

父任务 12-23-comment-translation-ux 的 4 个子任务（渐进翻译、缓存恢复、失败诊断、选区翻译）全部完成并归档，功能代码与 spec 均已合入 main；现归档父任务。

### Main Changes

- 归档 12-23-comment-translation-ux（4/4 子任务已完成，关联提交 1347e672 / 4cc43075 / 49a7fce5 / 045445ca / ce64fb3a 等）

### Git Commits

(No commits - planning session)

### Testing

- [OK] 各子任务收尾均已通过 pnpm check:quick

### Status

[OK] **Completed**

### Next Steps

- 新建注释翻译后续优化任务：① 无 session 翻译与 hook 静音；② 译文块光标定位修复


## Session 617: 无会话注释翻译与 hook 静音
<!-- trellis-session: v=2 fp=b7a537403febafaf -->

**Date**: 2026-12-24
**Task**: 无会话注释翻译与 hook 静音
**Branch**: `main`

### Summary

完成子任务 12-24-comment-translation-headless：Claude/Pi/Codex 改走 core::exec 原生无会话 headless 一次性执行（prompt 走 stdin），OpenCode 走 Serve 临时会话（[neeko-translate] 标题 + 权限 deny + 静音登记 + 用完 cancel/DELETE + 扫描过滤），5 个 hook 模板与 ingest 服务端按 NEEKO_HOOK_SILENT/tr_/静音集合丢弃上报；前端 tauriTurn 改为 translation_run_once/translation_cancel 一次性请求并同步清理 TRANSLATION_EVENT。

### Main Changes

- 新增 collect_child_output_stdin_cancellable 与 core::exec::run_stdin_cancellable（强制 kill_tree）；identity_env 新增 NEEKO_HOOK_SILENT 加入 AMBIENT_KEYS
- translation 迁为目录模块：profile（claude/pi/codex argv 与输出解析）、process_once、mute（有界静音集合与 tr_ 判据）、session_once（单 turn 驱动与清理端口）、service（带 token 的在途 RUNS、translation_run_once / translation_cancel）
- OpenCode：AgentContext.ephemeral、serve 会话 title [neeko-translate] 与权限 deny、早期静音登记、delete_serve_session、OpenCodeAdapter v1/v2 扫描过滤；ACP ephemeral 暴露 native id
- 5 个 hook 模板 HTTP 出口静音守卫 + ingest via_blocking_pool 进阻塞池前丢弃静音事件；templates 测试补齐
- 前端 translationApi/tauriTurn 改一次性调用 + runId abort 取消；isTranslatableAgent 支持 claude/pi/codex headless；TranslationView/tauriTurn/pipeline/translateSegments 测试迁移与补充
- 同步 comment-translation.md / agent-hooks-domain.md / state-management.md spec；移除 TRANSLATION_EVENT 双端常量与 translation_stream

### Git Commits

(No commits - planning session)

### Testing

- [OK] cargo test --lib 全量 4147 passed, 11 ignored；定向 translation 43 / templates 19
- [OK] pnpm check:quick 32 条护栏全绿；前端相关 vitest 95 passed
- [OK] 变异验证 9 项均改坏→红→还原通过（无会话参数、tr_ 判据、v1/v2 扫描过滤、tauriTurn abort、parse_codex_jsonl failed 优先、token 代际、清理端口、HTML 回落、ACP native id、早期静音登记）

### Status

[OK] **Completed**

### Next Steps

- 执行子任务 12-24-comment-translation-cursor（译文块光标定位修复）


## Session 618: 修复注释译文块光标定位错乱
<!-- trellis-session: v=2 fp=38e3e627b7df7718 -->

**Date**: 2026-12-24
**Task**: 修复注释译文块光标定位错乱
**Branch**: `main`

### Summary

完成子任务 12-24-comment-translation-cursor：below 块装饰吸附行尾并加 side:1，消除劈行/幽灵空行/coordsAtPos null 与光标消失；块根去垂直 margin 改 __body 内层视觉容器；补 estimatedHeight/lineBreaks 与带 key 的 requestMeasure；inline 译文单行化。

### Main Changes

- commentDecorations 新增 blockWidgetAnchorAt（钳制后吸附 doc.lineAt(entry.to).to）；commentWidgets 抽取 widget 类，below 块 side:1 + 内外两层 DOM + 高度估算 + inline 单行化
- commentView 块装饰按 doc 吸附挂点，plugin 在 payload/doc 变化时以 COMMENT_TRANSLATION_MEASURE_KEY 请求测量
- editor.css 块根 margin:0 + padding 间距，__body 承载视觉样式；stylesWiring 增 __body 与无非零垂直 margin 断言
- 新增 commentCursorStability 测试（LF/CRLF/EOF、行中 entry.to、selection/doc 不变、measure key、inline 单行化）；同步 comment-translation.md 块挂点契约与踩坑记录

### Git Commits

(No commits - planning session)

### Testing

- [OK] comment 目录 + useCommentTranslateActions/useCommentTranslateRestore：23 文件 502 用例全绿；check:quick 34 条护栏全绿
- [OK] 变异验证 4 项：side:1→0、去行尾吸附、删 requestMeasure、CSS 恢复垂直 margin 均变红后还原

### Status

[OK] **Completed**

### Next Steps

- 父任务 12-24-comment-translation-headless-cursor 两个子任务完成，做集成核对后归档


## Session 619: 归档父任务：无会话翻译与光标定位修复
<!-- trellis-session: v=2 fp=4f6a77aef3805539 -->

**Date**: 2026-12-24
**Task**: 归档父任务：无会话翻译与光标定位修复
**Branch**: `main`

### Summary

父任务 12-24-comment-translation-headless-cursor 的两个子任务（无会话注释翻译与 hook 静音、译文块光标定位修复）均完成实现、复核、变异验证并归档；集成核对通过 check:quick 34 条护栏与相关前后端测试。

### Main Changes

- 归档 12-24-comment-translation-headless-cursor（2/2 子任务归档；子任务 1 headless + OpenCode 无残留 + hook 静音，子任务 2 块挂点吸附行尾 + side:1 + 高度模型/requestMeasure + CSS 内层容器）

### Git Commits

(No commits - planning session)

### Testing

- [OK] 集成复核：cargo test --lib 4147 passed, 11 ignored；前端相关 vitest 全绿；pnpm check:quick 34 条护栏全绿

### Status

[OK] **Completed**

### Next Steps

- 业务代码与 spec 改动仍在工作树未提交，待用户审查后提交（bookkeeping 已单独提交）


## Session 620: 整理注释翻译改动（前端 + Rust）并提交无会话翻译与光标定位修复
<!-- trellis-session: v=2 fp=292dd7e19a838671 -->

**Date**: 2026-12-24
**Task**: 整理注释翻译改动（前端 + Rust）并提交无会话翻译与光标定位修复
**Branch**: `main`

### Summary

对工作区积压的注释翻译改动做 DRY / 死代码 / 分层整理（前端 React + Rust 两侧），随后把两笔子任务成果（无会话翻译、译文块光标定位）连同 spec 拆成 4 笔原子提交。

### Main Changes

- 前端去重：useBusyAction / ToolbarDivider / types.ts 收敛选区工具条三段式重复与 5 处分隔条；SELECTION_TRANSLATE_LABEL 与 CLASS_* 常量消除 7 处标签与 12 处类名字面量；decorationSetOf 合并两套装饰集构造；createBelowContainer 合并 below 两层 DOM；删除 commentView 的 CommentDisplayMode 与 createBelowWidgetForTest 再导出
- Rust 去重：aborted_error 统一 headless / 会话式两条路径的取消与超时映射；is_suppressed_hook_by 合并生产与测试谓词；shared_serve_connection 替代空 cmd 伪启动；删除逐字重复的 session_delete_path 与忽略 receiver 的 delete_serve_session；去掉 ServeAdapter::default()；is_opencode_translate_title 收 Option<&str> 消除 4 处判空样板
- 提交：873aeda3 feat(agent) 无会话翻译 + hook 静音；ee2160a4 fix(editor) 块挂点吸附行尾与高度模型；3177febc docs(spec)；eee1662e refactor(editor) 翻译入口图标化 + 标签常量

### Git Commits

| Hash | Message |
|------|---------|
| `873aeda3` | feat(agent): run comment translation in a sessionless turn |
| `ee2160a4` | fix(editor): stop comment translation blocks from breaking the cursor |
| `3177febc` | docs(spec): record sessionless translation and block anchor contracts |
| `eee1662e` | refactor(editor): make the selection translate entry icon-only |

### Testing

- [OK] cargo clippy --all-targets -- -D warnings 零警告
- [OK] cargo test --lib 4147 passed / 11 ignored
- [OK] 前端相关 vitest 618 passed（35 文件）
- [OK] pnpm check:quick 34 条护栏全绿

### Status

[OK] **Completed**

### Next Steps

- 本地领先远端，待 push（由 pre-push hook 与 CI 的 test_rust / test_fe 兜底）


## Session 621: 整理「插入当前」改动的 React 去重与分层
<!-- trellis-session: v=2 fp=6be513c29c6c331c -->

**Date**: 2026-12-24
**Task**: 整理「插入当前」改动的 React 去重与分层
**Branch**: `main`

### Summary

对 12-24 插入端口任务的 React 改动做 DRY / 死代码 / 分层整理：抽出 4 个可复用单元（选择器打开前焦点的捕获与交还、列表高亮键盘导航、端口 isActive 唯一写法、三条插入通道 + session 兜底），删除 ProjectView 三段重复模板与两个选择器重复的焦点捕获 / 键盘导航 / 死包装函数。ProjectView 305→252 行，component_size 基线同步下调。

### Main Changes

- 新增 shared/inputs/insertOpenerFocus.ts（useInsertOpenerFocus + handBackInsertFocus）、shared/hooks/useListHighlightNavigation.ts、shared/inputs/insertPortActivation.ts（createCurrentTabIsActive）、app/hooks/useWorkspaceInsertChannels.ts（三条通道 + insertWithActiveSession 兜底）
- PromptsStatusSection / PromptInsertDialog 改用共享 hook：删除本地 returnFocusRef、selectedIdx、重复的 ↑↓/Enter 分支与 handleConfirm 死包装；PromptInsertDialog 清空搜索按钮补 resetHighlight
- ProjectView 三条插入通道迁到 useWorkspaceInsertChannels（register(insertChannels) + 命令面板复用）；TerminalView 端口 effect 增加 !activeTabId 守卫；editorInsertPort 去掉 useEditorStore / selectCurrentTabId 两个 import
- 测试：新增 3 个测试文件 14 例（insertOpenerFocus 4 / useListHighlightNavigation 5 / useWorkspaceInsertChannels 5）；4 处 document.activeElement 断言改 toHaveFocus；execCommand 替身加带理由的 eslint-disable
- 同步 spec（interaction-patterns 补记三个共享件与「未投递就关闭必须丢弃登记」不变式）与 tools/guards/ledger/component_size.json（ProjectView 基线 300→252）

### Git Commits

(No commits - 业务代码未提交，见 Next Steps)

### Testing

- [OK] pnpm check:quick 47 条护栏全绿（0 违规）+ 改动文件单测通过
- [OK] npx vitest run 相关 33 文件 236 passed；新增测试 14 例全绿

### Status

[OK] **Completed**

### Next Steps

- 业务代码与 spec 改动仍在工作树未提交，待用户审查后提交（bookkeeping 已单独提交）


## Session 622: 重启恢复打开页面 + 激活项目持久化
<!-- trellis-session: v=2 fp=20a8a50ad96f17ad -->

**Date**: 2026-12-25
**Task**: 重启恢复打开页面 + 激活项目持久化
**Branch**: `main`

### Summary

应用重启后恢复中心页、编辑器 tab、布局与激活项目；终端/Chat 经 live session id 走既有 resume 链

### Main Changes

- 新增 open-pages 快照（localStorage neeko.open-pages.v1）：只存页面结构，内容/脏标记/草稿/队列不落盘
- useOpenPagesRestore + app/hooks/open-pages/：按空间恢复 tab、id 映射后写回 editorLayout，逐项失败隔离且不参与 splash 门控
- editorStore 新增 restoreLayout：只接受存活 id、G1 单值 surface、左组为空并回、清 lastTabActivation
- recreateSessionTab 返回实际 tab id，并从 features/live-sessions 门面导出
- 后端合并写入：project_sessions_of / save_projects_preserving / save_session_from_client，局部保存不再重置 active_project_id / worktree_state / sidebar_width
- set_active_project 更新内存槽后落盘；useSessionBootstrap 先 await projectsReady，激活态写在 git 早退之前

### Git Commits

(No commits - planning session)

### Testing

- [OK] cargo test --lib 4147 passed；cargo test --test unit 128 passed；cargo fmt --check + cargo clippy -D warnings 干净
- [OK] pnpm test:fe 1097 files / 10311 tests passed；pnpm check:quick 33 条护栏全通过
- [OK] 新增用例含变异验证：去掉 await projectsReady、把非 git 早退回挪到 setState 前，均变红

### Status

[OK] **Completed**

### Next Steps

- 真机验收（implement.md「手工验收」）：页面/tab/布局恢复、终端与 Chat resume 链、切换项目后重启、局部保存不重置其它字段
- untitled tab、合并 diff、lastTabActivation 为有意不恢复项；若需支持另立任务


## Session 623: Claude 会话侧栏状态与高亮：回合中途 Enter 丢绿点、动作槽卡死
<!-- trellis-session: v=2 fp=21caf1aa565cc30c -->

**Date**: 2026-12-25
**Task**: Claude 会话侧栏状态与高亮：回合中途 Enter 丢绿点、动作槽卡死
**Branch**: `main`

### Summary

Claude 回合中途 Enter 不再清 Running 观察；会话行 showActions 不再被关闭回焦 / Rename 卸载菜单卡死

### Main Changes

- 后端 report_terminal_input 按 agent_id 分流：agent 终端只置 has_user_input（不翻轮/不清观察/不改 state），纯 shell 保持 Enter 轮次边界
- 新增 report_agent_terminal_input（line_has_ended / 已置位短路，幂等零写入）
- SessionListRow：useSessionRowOverlay 去掉 actionsFocused，showActions === menuOpen；startRename 先 setMenuOpen(false) 再进 draft
- HoverActionSlot 删除无消费者的 onFocus/onBlur props；meta 补 group-focus-within/session:opacity-0
- SessionRowMenu 记录打开方式：指针打开的菜单关闭时 onCloseAutoFocus preventDefault，键盘打开仍回焦
- spec：live-sessions-state.md 规则 9 补 agent 终端例外；state-management.md 补侧栏覆盖槽/高亮契约

### Git Commits

| Hash | Message |
|------|---------|
| `1ac81467` | fix(live-sessions): keep agent sessions running on mid-turn Enter |
| `ab33d8f9` | fix(sidebar): stop session row highlight from sticking |

### Testing

- [OK] cargo test live_sessions::registry::tests::terminal_input 8 passed；live_sessions::registry::tests 119 passed
- [OK] 前端 SessionList / useSessionRowOverlay / HoverActionSlot / SessionRowMenu / UnitSessionList 68 passed
- [OK] pnpm check:quick 全通过（32 条 guard + tsc + clippy + 相关单测）
- [OK] 变异验证：还原 agent 分支 → 两条后端回归红；去掉 setMenuOpen(false) / onCloseAutoFocus guard → 对应前端回归红

### Status

[OK] **Completed**

### Next Steps

- 真机验收：Claude 回合中途 Enter 绿点保持；多行 ⋯ 菜单操作后无残留高亮、切项目不灭


## Session 624: 实时会话标题观察与回调更新
<!-- trellis-session: v=2 fp=2617fb82374ce4b3 -->

**Date**: 2026-12-29
**Task**: 实时会话标题观察与回调更新
**Branch**: `main`

### Summary

conversation 标题观察经回调写入实时注册表；Codex 共享 daemon hook 归属兜底；pi/omp 开工即上报主题并监听改名

### Git Commits

| Hash | Message |
|------|---------|
| `b81dd48` | feat(live-sessions): observe conversation titles and bind daemon hooks |
| `f9a8f92` | feat(agent-hooks): report session titles from pi and omp |
| `a75a36f` | docs(spec): sync title observation and hook attribution contracts |

### Status

[OK] **Completed**


## Session 625: 文件规模治理：死代码清理与高内聚重构
<!-- trellis-session: v=2 fp=f88558931492c573 -->

**Date**: 2026-12-31
**Task**: 文件规模治理：死代码清理与高内聚重构
**Branch**: `main`

### Summary

拆分超 500 行模块并清零文件规模基线；新增 check_file_size ratchet 护栏；收敛前端重复类型/逻辑并清理死代码与调试日志

### Main Changes

- Rust/前端 god 模块按职责拆分，全部生产文件降至 ≤500 行
- 删除影子副本、孤儿文件与零引用 API 封装，收敛重复类型与 strip_ansi
- 新增 check_file_size 护栏与空基线语义，同步 ledger/spec

### Git Commits

| Hash | Message |
|------|---------|
| `0ae9d9d6` | refactor(repo): split oversized modules and enforce 500-line budget |

### Testing

- [OK] cargo test 4312 passed / 15 ignored；vitest 1096 文件 / 10353 tests；pnpm check:quick 50/50

### Status

[OK] **Completed**
