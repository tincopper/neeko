# 主线程阻塞 & 性能风险审计（tauri://localhost 高 CPU）

> 输入证据：用户提供的 Web Inspector Timelines 15s 录制（2026-12-16）。
> 结论分三级：**已证**（trace 直接可见）／**静态确定**（代码路径可判定）／**待验证**（需 profile）。
> 范围：前端 JS 主线程、渲染层、IPC 层、终端流水线；不含与 WebContent 无关的进程。

## 0. 输入证据回放（15s 录制）

| 轨道 | 观测 | 结论 |
| --- | --- | --- |
| CPU | 基线全程不断（约 20–30%）+ 11.3–11.6s 尖峰 **218.5%**，尖峰主体为浅绿（JS） | 两件事叠加：持续基线 + 单次重 JS 任务 |
| Network | `wait_live_sessions` 25.11s 挂起；两个会话 `terminal_drain_wait` 每 **500–640ms** 回一次小包（6B/197B/201B/402B/765B）；**每次有数据后紧跟一个 `terminal_drain` 返回 0B**（620.7ms/485.4ms，与同批 long-poll 时长一致） | 2 个终端在流式吐字节；每个 chunk 多打一次 IPC；瞬时命令却在排队 |
| Layout & Rendering / JS & Events | 每 ~0.5–0.6s 一小簇，与 drain 回包**严格对齐** | 持续基线的节拍源 = 终端 chunk 流水线 |
| Memory | 峰值 941.77 MB；10.2s 爬升 → 11.3s 达峰 → 11.6s 回落，与尖峰同时 | 单次重任务分配了几百 MB |
| JS Allocations | 0–11s 持续有分配 | 持续存在分配源（流式 chunk / React 渲染 / 事件） |

> 注：Screenshots + JavaScript Allocations 轨道本身开销很大，测基线时应先关掉再录。

---

## A. 主线程阻塞动作（同步重活）

### A1. Rust **同步** `#[tauri::command]` 在 Tauri 主线程执行 —— 全仓 113 个

依据：`src-tauri/AGENTS.md`「Command 层保持极薄」+ `.trellis/spec/backend/integrations-domain.md:72`（"同步 `#[tauri::command]` 在主线程跑"）。
同步命令会占用 Tauri 主线程（窗口事件循环），期间窗口拖动/菜单/IPC 派发全部排队；阻塞时间取决于磁盘/仓库大小。

统计：`#[tauri::command]` 共 398 个，其中**非 async 113 个**。最重的几类（静态确定）：

| 命令 | 位置 | 阻塞原因 | 前端触发频率 |
| --- | --- | --- | --- |
| `refresh_git_info` | `src-tauri/src/project/commands.rs:237` → `project/manager.rs:253` → `common/git/local/metadata.rs:13` | 持 `project_manager` 锁，在**主线程**调 libgit2 `Repository::open` + 分支/worktree 枚举 | 状态栏分支点击 / 刷新按钮（`BranchItem.tsx:19,31`、`useRefreshGitInfo`） |
| `save_session` / `save_config` / `load_session` / `load_config` | `src-tauri/src/session/commands.rs:9,28,34,66` | 同步磁盘 JSON 读写；`save_config` 还同步做 LSP 设置应用 + 菜单项同步 | 侧栏宽度拖动（300ms 防抖）、worktree 状态变化、任意设置变更（整份覆盖写） |
| `update_conversation` | `src-tauri/src/conversation/commands.rs:261` | 同步写会话文件 | 会话改名/删除等 |
| `lsp_get_server_logs` | `src-tauri/src/lsp/commands.rs:222` → `lsp/manager.rs:1660` | 同步 `snapshot_logs(limit=500, max_bytes)` 构造最多 500 条日志 | **Console 面板激活 LSP 会话时每 2s 轮询**（`TaskConsolePanel.tsx:24,93`） |
| `discover_task_configs` | `src-tauri/src/task/commands.rs:22` | 同步目录扫描 `discover_tasks` | 打开任务对话框 |
| `dap_discover_entries` | `src-tauri/src/dap/commands.rs:59` | 同步项目入口点发现 | 打 Debug 面板 |
| `list_deployed_mcp` / `list_deployed_commands` | `src-tauri/src/library/mcp/commands.rs:892,967` | 同步扫描部署目录 | 打开 Library 面板 |
| `agent_hooks_status` | `src-tauri/src/agent/hooks/commands.rs:45` | 同步 `status_all()` 读多个 CLI 配置 | 设置页 / 启动 |
| `get_wsl_distros` 等 | `src-tauri/src/connection/commands.rs:8-20` | 同步起子进程（仅 Windows） | 连接对话框 |
| `work_item_*` 系列 | `src-tauri/src/work_items/commands.rs:54-213` | 同步读写/调度 | 看板交互 |

**验证**：Web Inspector Console 里 `performance.now()` 包一次调用耗时；或 `sample` 主进程看 `manager.refresh_git_info` 栈。
**修复方向**：把频繁/重 IO 的同步命令改 `async` + `tokio::task::spawn_blocking`（对齐 `set_active_project` 的做法）；优先 `refresh_git_info`、`save_config`、`lsp_get_server_logs`。
**收益**：中–高（卡顿/掉帧的直接来源之一；大仓库上 `refresh_git_info` 可实测到几十~几百 ms）。

---

### A2. `read_file_content` **无大小上限**，整份文本走 JSON —— 触碰红线 4

- 后端：`src-tauri/src/file/commands.rs:155-171`，`max_bytes: None`（注释写明"项目内读取无大小上限"），返回 `FileContent { content: String, ... }`（`common/types.rs:72`）→ **单个 JSON 响应可能 >2MB**（红线 4 明令禁止，且明确点名"大文本"）。
- 前端：`useFileViewTabOps.ts:93`（打开文件）、`:63`（重开已存在的 tab）、`useFileTabRefresh.ts:48`、`useEditorSave.ts:114`（外部修改 reload）；`512KB` 阈值**在读完以后**才判（`FileEditor.tsx:107`、`FileEditorFallback.tsx:26`），拦不住 IPC/JSON 解析。
- 机理：主线程要做 (1) IPC 响应体 JSON 解析出一整条大字符串，(2) React 状态里持有大字符串，(3) 后续任何 stringify（保存/外部对比 `newContent.content !== oldContent.content`）再扫描一遍。
- 对照：`read_file_bytes`（`file/commands.rs:182`，分片 1MB，二进制 Response）与 `readExternalFileContent`（512KiB 上限）已经是正确形态 —— 只有项目内文本读漏了。

**验证**：打开一个 5–50MB 的 `.log` / `.json` / lockfile，录 Timeline 看 10–11s 位置是否出现 A 段的尖峰形态（内存暴涨 + JS 浅绿块）。
**修复方向**：加 `max_bytes`（≤512KB，同 `FileEditor` 可编辑阈值），超限返回 `is_binary=false, size, content: ""` + `oversized` 标记走只读占位；或改 `read_file_bytes` 分片流。
**收益**：高（同时消除红线 4 违规与"打开大文件卡死/内存飙升"）。

---

### A3. 终端 chunk 单次最大 512KB，直接 `term.write` 进主线程 parse

- 后端 `SessionDrain` 容量 512KB（`src-tauri/src/common/terminal/drain.rs:25`），pump 高水位 256KB、16ms 合并窗（`terminal/pump.rs:32-33`）。`wait_drain` 一次 `take_all()` 把**全部积压**返回。
- 前端 `writeChunk`（`TerminalViewBase.tsx:371-395`）把整块 `ArrayBuffer` 一次交给 `term.write`；背压闸门 `MAX_IN_FLIGHT_WRITES = 8`（`drainLoop.ts:27`）只数**在途 write 条数**，不看字节。
- 机理：一次 `cat` 大文件 / 编译输出高峰 → 单 chunk 几百 KB → xterm 主线程 parse（虽然 xterm 内部有 12ms 分片，但整批解析仍占用主线程 CPU）+ Canvas 渲染器整屏重绘（见 B3）。
- **验证**：`cat` 一个 5MB 文件，录 Timeline 看 JS 是否被长条占满。
**修复方向**：`writeChunk` 按上限（如 64KB）切片逐片 `term.write` 并在片间让出（已有 `pendingWrites` 回调）；或后端 `take` 时按 `max_bytes` 截断返回（剩余留队列）。

---

### A4. agent chat 流式：每 rAF 整条消息 **ReactMarkdown + rehype-highlight 全量重解析**

- 流式链路：Rust `bridge` 16ms 合帧 emit（`agent/chat/bridge.rs:23`）→ `useAgentChat.ts:236` listen → `useTurnStream.ts` `pushDelta` → `useDeltaBatcher`（rAF 合并 flush，`useDeltaBatcher.ts:46-56`）→ `setMessages`。
- 每次 flush 更新最后一条 assistant 消息的 `text` → `MessageContent`（`agent-chat/components/MessageContent.tsx:78-105`）`memo` 失效（text 变了）→ **整条消息重新 `ReactMarkdown` 解析 + `remarkGfm` + `rehypeHighlight` 全量高亮**（highlight.js 逐个代码块重新词法分析）。
- 叠加：`MessageList` **非虚拟化**（`MessageList.tsx:130` 直接 `void scrollRef`），每次 messages 变化整棵树 `map` 一遍；`contentSignal` 每次 `messages` 变化 O(messages × blocks) 归约（`AgentChatTabView.tsx:124-133`）。
- 机理：流式输出期间每秒最多 60 次 flush，消息越长单次 markdown 解析越贵（10KB+ 带代码块的消息可达数 ms~十几 ms/次）→ 这是**持续基线**在进行中的 agent 会话下最可能的第二来源。
- 对照：`MessageContent` 已有 memo、`OutputScroll` 已虚拟化，说明作者知道成本；但**流式中的那条消息**没有任何节流/降级。

**验证**：在 agent 流式输出时录 Timeline，看 `JavaScript & Events` 是否与 flush 同频；或临时把 flush 改 250ms 对比 CPU。
**修复方向**：流式期间 `text` 变更降频（≥100–200ms 或按字符数阈值）；或流式中渲染纯文本/轻量 markdown，`turn_end` 后再高亮；`MessageContent` 可按 `isStreaming` 走轻量分支。

---

### A5. macOS 上 Tauri `emit` = **evaluateJavaScript**：事件数量 × 监听者数量

`src/shared/utils/drainLoop.ts:132-138` 与 `src-tauri/src/common/file/watcher/sink.rs` 的注释都写明：macOS 上每个 Tauri 事件送达 = 一次 `evaluateJavaScript`，WebKit 无条件对完成值做结构化克隆 + JSON 序列化。**每个事件、每个监听者各一次**。

统计 `listen(...)` 注册数（静态）：

| 事件 | 监听者数 | 载荷 | 触发频率 |
| --- | --- | --- | --- |
| `GIT_STATUS_SNAPSHOT_EVENT` | **4**（`useGitStatusEventsSync`/`useGitChangeEditor`/`useConflictStages`/`useDiffData`） | 完整快照：`entries` 上限 1000 条（`common/git/status_worker/writer.rs:11`）→ 约 100–200KB JSON | 每次 git status 变更（构建/agent 写文件时成串） |
| `GIT_CHANGED_EVENT` | **3**（`useGitBlameEditor`/`useGitChangeEditor`/`useGitStatusEventsSync`） | 小 | git 元数据变化 |
| `AGENT_CHAT_EVENT` | 1 | `SequencedEvent[]` | 流式期 ≤60Hz（16ms 合帧） |
| `LSP_DIAG_EVENT` / `LSP_PROGRESS_EVENT` / `LSP_SESSION_EVENT` | 每 channel 1（refcount 单订阅） | 诊断数组 | 每次 `publishDiagnostics` |
| `SESSIONS_EVENT` | 1 | 版本号 | 会话状态/标题变化 |
| `FILE_TREE_CHANGED_EVENT` / `FILE_CHANGED_EVENT` | 1（shared） | 目录列表 / 路径 | 文件变化（防抖后） |

**问题点**：`git-status-snapshot` 一个快照会做 **4 次 eval + 4 次完整快照 JSON 克隆/解析 + 4 个订阅者各自 setState**。快照大（1000 条）时单次就几十 ms 主线程。应改成单一 listener + 模块级 store 分发（或复用已有的 `gitStore` 单一入口）。
**验证**：Timeline 的 JS 轨在 git 密集写入（如构建、git checkout）时是否出现与 snapshot 同频的大块；Network/JS 里搜 `git-status-snapshot` 计数。
**修复方向**：监听者收敛为 1（store 单一 owner，组件订阅 store 派生值）。

---

### A6. LSP `didChange` 全量文档同步（服务器只支持 Full 时）

- `@codemirror/lsp-client` 在每次请求前 `sync()` 发 `textDocument/didChange`；`tauriLspTransport.ts:105-113` 用 `invoke('lsp_transport', { message })`，Tauri 对 args 做 **JSON 序列化**（前端主线程 stringify）。
- 代码注释已承认"didChange 全量同步可达数 MB"（`:103`）。若服务器 `textDocumentSync` 只声明 Full（`supportSync == 1`），每次 keystroke 触发的补全/诊断 = 整篇文档 JSON 化 + IPC + Rust `serde_json::from_str`（`lsp/commands.rs:439`）+ 转发 LSP。
- 静态风险随文件大小线性；小文件无感，大文件（>1MB）会明显卡输入。
**验证**：在 1MB+ 文件里连续打字录 Timeline；或在 Rust `lsp_transport` 打点消息字节数。
**修复方向**：确认各语言服务器是否提供 Incremental；对只支持 Full 的服务器启用 debounce / 仅在不影响正确性的时机同步（lsp-client 侧能力）；或把 transport 改成二进制（ArrayBuffer）+ 后端直接转发不重新 JSON 解析（需改 Rust）。

---

### A7. 拖拽 resize 未做 rAF 节流

- `useDragResize.ts:81-85`：每个 `mousemove` 直接 `setSize` → React 重渲染（面板宽度变化会重排其子内容）。
- `TaskConsolePanel.tsx:100-115`：`mousemove` → `setPanelHeight`（同）。
- `SplitLayout.tsx:108` 同理。
- 机理：macOS 触控板/高刷鼠标 `mousemove` 可达 60–120Hz，React 渲染与布局重算跟不上就积压；同时宽高变化会触发 `ResizeObserver`（`observeContainerSize`→`scheduleFit` → xterm `fit()` + `resize_terminal` IPC）。
**验证**：拖侧栏/控制台高度时录 Timeline，看 frame 是否超时（长条）。
**修复方向**：mousemove 只记录最新值，rAF 里 setState；拖动中的 xterm fit / IPC resize 做 trailing 防抖。

---

### A8. 每个 chunk 多打一次 `terminal_drain`；长轮询占位造成 IPC 排队

- `drainLoop.ts:243-283`：`drainWait` 收到非空 chunk → `write` → `inner.onWake()` → `runDrainLoop` → 再发一次 `terminal_drain`（trace 里成对出现，均为 0B）。
- 痕迹证据：后端 `terminal_drain` 是瞬时返回（`terminal/commands.rs:127`，仅 `take_and_rearm`），但 trace 里它耗时 **620.7ms / 485.4ms**，与同批 `terminal_drain_wait` 时长一致 → 请求在排队（custom protocol `ipc://` 并发槽被未决 long-poll 占满；未决数 = 会话数 + 1 个 `wait_live_sessions`）。
- 推理（需实测确认）：会话多时每个普通 IPC（`list_*`、`save_*`、`terminal_drain`）都可能被拖到几百 ms，表现为"点啥都有延迟"。
**验证**：Web Inspector Network 里看并发 `Pending` 数；把会话数加到 8+ 观察 `terminal_drain` 时长。
**修复方向**：① 去掉每个 chunk 后的额外 `terminal_drain`（`wait_drain` 自己会在非空时立即返回，下一轮 long-poll 等价覆盖；或改为"仅当 `pendingWrites` 低且距上次 <X"）；② 合并多会话 drain 为单条 IPC（或单个通道）；③ 若确认是连接池限制，`wait_live_sessions` 与 drain 复用同一挂起通道。

---

### A9. 后台/隐藏终端仍持续 drain + `term.write`

- 每个 `terminalCache` entry 一条 long-poll + 写入循环（`TerminalViewBase.tsx:330-420`），只有 paint 被 xterm 可见性门暂停，**parse 与内存分配照常**。
- 会话越多基线越高（线性）。
**修复方向**：不可见（且非 pinned）终端暂停 drain（后端 `SessionDrain` 已支持 detached 尾部语义 `drain.rs:31`，或新增"暂停消费"态），切回时再拉。

---

### A10. 未虚拟化的大列表

| 列表 | 位置 | 规模 |
| --- | --- | --- |
| agent 消息流 | `agent-chat/components/MessageList.tsx:130` | 会话内消息数（几十~几百）× 每条含 markdown |
| 诊断列表 | `lsp/components/DiagnosticsPanel.tsx:78` | 全项目诊断（tsc/java 可上千） |
| git 变更列表 | 侧栏/Changes 面板 | ≤1000（后端上限） |
| 会话列表 | `live-sessions/components/SessionList.tsx` | 全部活跃会话（unvirtualized，行含 `SessionStatusIcon`） |

已有虚拟化的只有：`OutputScroll`（工具输出）、`ConversationViewer`、`FileTreeList`。
**修复方向**：诊断列表与消息流优先上 `VirtualList`/`tanstack-virtual`（项目已有实现）。

---

## B. 渲染 / 样式性能问题

### B1. `live-dot-running` 呼吸环用 `box-shadow` 动画（非合成属性）

`src/styles/motion/animations.css:63-68`：

```css
@keyframes live-dot-pulse {
  0%   { box-shadow: 0 0 0 0 color-mix(in srgb, var(--accent-green) 55%, transparent); }
  70%  { box-shadow: 0 0 0 5px transparent; }
}
.live-dot-running { animation: live-dot-pulse 1.9s ease-out infinite; }
```

- `box-shadow` 不进合成层 → 每帧主线程重绘；`color-mix()` 每帧重算色值。
- 每个 running 会话在**侧栏行 + tab 前导点**各 1 个（`shared/components/SessionStatusIcon.tsx:47`），数量随会话数增长。
- **修复**：改伪元素 `::after` 用 `transform: scale()` + `opacity` 关键帧（合成层零重绘）。
- **验证**：关掉 animation（DevTools 临时禁）看 CPU 下降；或看 Layers 是否有独立层。

### B2. `transition: all`

`src/styles/components/agent.css:54,61,69,144,207,241,304` 共 7 处 `transition: all`。会连带触发布局类属性的过渡（如 width/height/字体），hover 频繁的列表行上开销放大。改为精确属性列表（`transition: background-color .15s, color .15s, border-color .15s`）。

### B3. 终端默认走 **Canvas** 渲染器（WebGL 关闭）

`src/features/settings/api/appConfigNormalize.ts:48` → `terminalGpuAcceleration: false` 默认；`applyRenderer`（`shared/utils/terminal.ts:710`）走 `loadCanvasAddon`。TUI（agent CLI spinner/进度条）高频重绘时 Canvas 是整视口重绘；WebGL 有图集缓存低成本得多。
**验证**：设置里打开 GPU 加速，同场景录 10s 对比 CPU。
**修复方向**：默认开启（探测 WebGL 可用后自动用，不可用才回退 Canvas）；或首次运行提示。

### B4. 滚动条自动隐藏：document 级 capture scroll 监听 + 每次 class 切换

`src/shared/utils/scrollAutoHide.ts:42-56`：全局 `scroll` capture 监听 → `classList.add('is-scrolling')` + `setTimeout` 3s 后移除 → `.is-scrolling` 改 `scrollbar-color`（会触发滚动条重绘）。任何容器的每次滚动（含流式消息自动跟随的 scroll）都会走一遍；再加上终端 `onScroll` 里的 `scrollIdleRef.reveal()`（`TerminalViewBase.tsx:223,265`）同样按 chunk 增删 class + 起 timer。
**修复方向**：合并两个机制；用 CSS（如 `:hover`）替代 scroll 事件驱动；或对滚动容器用一次性 `scroll` 防抖（不随每次事件起新 timer）。

### B5. 常驻定时器清单（各自都会触发 IPC / 渲染）

| 定时器 | 位置 | 间隔 | 成本 |
| --- | --- | --- | --- |
| `useWorkingStatus` | `agent-chat/hooks/useWorkingStatus.ts:70` | 1s | 仅 streaming 时 setTick |
| `DebugLaunchProgress` | `runner/components/DebugLaunchProgress.tsx:24` | 1s | 仅启动期 |
| `MemberDetailDrawer` lease tick | `agent-team/components/MemberDetailDrawer.tsx:92` | 1s | 抽屉打开时 |
| LSP 日志轮询 | `task/components/TaskConsolePanel.tsx:93` | **2s** | invoke → 同步命令（A1）→ 500 条日志 JSON → setState |
| 相对时间 tick | `live-sessions/components/SessionList.tsx:79` | 10s | 整张列表重渲染（`useNowTick` 返回新 `now` 传给所有行） |
| browser picker 重注入 | `browser/hooks/useBrowserPicker.ts:77` | 3s | 仅 picker 激活时 |
| 浏览器 reclaim 检查 | `browser/hooks/useBrowserReclaimManager.ts:36` | 60s | 轻 |
| 更新检查 | `updater/hooks/useAutoUpdateCheck.ts` | 6h / 聚焦 | 轻 |

**修复方向**：`LSP 日志轮询` 改长轮询或增量拉取；`useNowTick` 的 10s 重渲染把 `now` 只传给需要相对时间的行（或行内 memo 比较 `now` 同一值）。

---

## C. 已在代码里做好、**不要误伤**的部分（对照）

- `drainLoop` 的 long-poll + `pendingWake`/`maybePending` 闩锁 + 门闸（协议正确性不要简化）。
- `useScrollMemory` rAF/节流（`shared/hooks/useScrollMemory.ts`）。
- `OutputScroll`（>500 行虚拟化、>1000 行折叠）、`ConversationViewer`、`FileTreeList` 虚拟化。
- `containerObserver`（ResizeObserver 断自激 + rAF 合帧）。
- `lsp_transport` 失败路径才 `JSON.parse`（`:103`）、`delta` rAF 合并（`useDeltaBatcher`）。
- `useAgentChat` 的 listen 依赖稳定性（反例注释在 `:217`）。

---

## D. 待验证（需要 profile）

1. **11.3–11.6s 的 218.5% 尖峰 + 941MB**：单个重 JS 任务；从缩略图看当时窗口布局变了（可能打开/切换了视图）。需要点 Timeline 的 CPU 尖峰看 Details 调用树，或 `sample <WebContent pid> 5` 抓原生栈。
2. **IPC 排队假说**（A8）：`terminal_drain` 瞬时命令为何耗时 620ms。
3. **基线占比拆分**：停掉终端流后基线还剩多少（区分"终端流水线"与"常驻动画/定时器/事件"）。

---

## E. Top 修复清单（按性价比）

| 优先级 | 项 | 类型 | 预期收益 |
| --- | --- | --- | --- |
| P0 | **A2** `read_file_content` 上限 / 改二进制流 | 红线 4 + 卡大文件 | 高，直接消灭尖峰形态之一 |
| P0 | **B1** `live-dot-running` 改合成动画 | 渲染 | 中（常驻） |
| P1 | **A1** `refresh_git_info` / `save_config` / `lsp_get_server_logs` 等重同步命令异步化 | 主线程阻塞 | 中–高 |
| P1 | **A5** `git-status-snapshot` 监听者收敛为 1 | IPC/主线程 | 中（大快照 ×4 → ×1） |
| P1 | **B3** 默认开启 GPU 渲染器（探测通过时） | 终端渲染 | 中 |
| P1 | **A8** 去掉每 chunk 额外 `terminal_drain` + 单 chunk 字节上限 | IPC/主线程 | 中 |
| P2 | **A4** 流式 markdown 节流 / 流式中轻量渲染 | 主线程 | 中（进行中会话） |
| P2 | **A9** 隐藏终端暂停 drain | 多会话基线 | 中（会话多时） |
| P2 | **A7** 拖拽 rAF 节流 | 交互卡顿 | 小–中 |
| P2 | **B2/B4/B5** `transition: all`、滚动条监听、2s 日志轮询 | 渲染/杂项 | 小 |

---

## F. 下一步验证动作（3 步）

1. 关掉 Screenshots / JavaScript Allocations 轨，**停掉两个 agent CLI** 录 10s → 看基线是否还在（区分 A 类 vs B 类）。
2. 打开 **GPU 加速** 重录同场景 10s → 对比基线。
3. 复现 11.3s 尖峰 → 点 CPU 轨道看 Details 调用树（或 `sample` WebContent 5s），把 Top 函数贴出来。

---

## G. 方案级子任务（第一性原理拆解）

根因：**没有事件分级**（指针/选区/文档/后台派生全汇入 CM 事务总线）+ **派生全量求值**
（每个事务 O(N²) 重算 gutter、无合帧发布、4 条独立派生链）。

| 子任务 | 支柱 | 优先级 | 目录 |
| --- | --- | --- | --- |
| T1 事件分级：hover/链接高亮不进 CM 事务 | RC1 断 hover 重试放大环 | P0 | `12-16-perf-t1-hover-no-dispatch` |
| T2 gutter 增量求值：推模型 + RangeSet 归并 | RC2 去 O(M²)+stringify | P0 | `12-16-perf-t2-gutter-incremental` |
| T3 发布合帧 + 派生请求统一调度 | RC3/RC4 | P1 | `12-16-perf-t3-publisher-scheduler` |
| T4 非活动 tab 不常驻 EditorView（可选） | 常驻开销 O(tabs)→O(1) | P2 | `12-16-perf-t4-inactive-tab-unmount` |


---

## H. T3 实机追加发现（2026-12-16）：WKWebView gutter 布局放大（RC5）

Timeline（中文打字）显示主线程 **Layout 86.2% / JS 4%**；自动基准（临时 devPerfBench）
量化：每次按键 ≈ 2 次整页布局（`coordsAtPos` 强制布局 15–17ms + 帧布局 14–15ms）+ JS 4–5ms。
二分结论：

| 实验 | 结果 | 结论 |
| --- | --- | --- |
| `contain: layout style paint` 加编辑器/包装层 | 15ms 不变 | 非祖先传播 |
| 字体换 `monospace` | 不变 | 非 JetBrains Mono/CJK fallback |
| 隐藏 `.cm-layers` | 不变 | 非选区/光标层 |
| **隐藏 `.cm-gutters`** | 15ms → **2ms** | gutter 子树 |
| 纯文本节点改动（绕过 CM/React） | 13ms | gutter 存在即拖慢任何内容重排 |
| `.cm-gutter { min-height: 0 }` | 13ms → **2ms** | 根因 |

**根因**：CodeMirror base theme 的 `.cm-gutter { min-height: 100%; display:flex; flex-direction:column }`
在 `.cm-gutters`（flex 行、`height:100%` + 内联 `min-height:内容高度px`）里，WKWebView 对百分比
min-height 的 flex 列每次内容重排多做数遍布局（5 列 × 36–62 个 `height` 固定子项）。
**修复**：`src/styles/components/editor.css` 加 `.cm-editor .cm-gutter { min-height: 0 !important; }`
（CM 样式不入 @layer，必须 `!important`）；列仍由行 flex stretch 拉满，外观/点击区不变。
守卫：`src/styles/__tests__/gutterLayout.test.ts`。

**实机效果（用户验证）**：中文连续打字 CPU 峰值 **~70% → 最高 20%**；基准 `lineTextMutationLayout`
13→2ms、`typingLoop.coordsAtPos` 17→5ms、`frameLayout` 14→3ms。


---

## I. 后续治理排期（2026-12-17 用户确认）

| 任务 | 范围 | 状态 |
| --- | --- | --- |
| T4 `12-16-perf-t4-inactive-tab-unmount` | 非活动 tab 卸载 EditorView + `EditorState`（undo 历史）缓存；`FileViewer` 条件渲染 + prune；可见性门从源头消失 | 完成并归档（用户实机确认 CPU ~20%、功能正常） |
| T5 `12-17-perf-t5-perf-contracts` | `check_editor_perf_contracts` 护栏（裸 timer/updateListener 布局读/gutter CSS/基准隔离）+ `src/dev/editorPerfBench.ts` 正式化 + spec `editor-performance.md` | 完成并归档 |
| T6 `12-17-perf-t6-ipc-main-thread` | `read_file_content` 上限（红线 4）、同步 command 异步化、`git-status-snapshot` 监听收敛（4→1）、terminal drain 去冗余 IPC + 切片 + 隐藏 pause/detach | 完成并归档 |
| T7 `12-17-perf-t7-render-compositing` | `live-dot-running` 改 transform/opacity 伪元素环、GPU 渲染默认开启（WebGL 失败回退 Canvas）、流式 markdown 纯文本轻量分支、拖拽 rAF 节流、`transition: all` 清理；B4/B5 记录结论 | 完成并归档（用户确认；收尾审查修复见会话日志） |

| T8 `12-17-perf-t8-terminal-multiplex` | 终端 drain 多路复用（N 条挂起 long-poll → 1 条二进制帧请求 + 前端全局循环 + backpressure/pause/closed）；写入流水线串行 64KB 切片 + 宏任务让出 | 完成并归档（用户确认；收尾审查修复见会话日志） |
