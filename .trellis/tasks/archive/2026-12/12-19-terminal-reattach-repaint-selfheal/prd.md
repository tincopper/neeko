# 终端接回整屏重绘 · 单 effect 拆分 · GL 暖集 · stall 哨兵非破坏化

> 来源：`12-19-terminal-hidden-lossless-drain` 收尾评审的四项遗留（其 design.md §6「后续候选项」）。
> 用户要求对四项一并优化整改。

## Goal

把上一任务确立的边界贯彻到底：**可见性 / 显示属性 / 渲染侧故障，一律不许影响会话本身**。
接回后台会话后屏幕可信；改字号不重建终端；切回最近几个 tab 不重建 GL；写流水线卡死不杀 PTY。

## Requirements

- R1 **接回整屏重绘**：「后台运行 → 接回」与任何「新模拟器接旧 PTY」的路径，都要逼 TUI 整屏重绘。
  做法是后端 SIGWINCH 双跳（真实尺寸 → 多一行 → 还原）：同尺寸 `TIOCSWINSZ` 不发信号。
  Local / WSL / SSH 同一条序列。提供降级开关 `VITE_TERMINAL_REPAINT_KNOCK=0`（实机对比用）。
- R2 **会话生命周期与瞬态 props 解耦**：`TerminalViewBase` 的主 effect 只认会话身份；字体同步独立
  effect；`onSessionCreated` 读 ref。改字号不产生 GL 重建、drain wake 或会话重建。
- R3 **WebGL 暖集**：切走 tab 不再一律销毁 GL，最近 W 个隐藏终端留着（LRU）；暖集内切回只强制清图集。
  容量受配额约束；隐藏期间的上下文丢失不消耗恢复预算；销毁的终端离开暖集。
- R4 **stall 哨兵非破坏化**：(a) 连续两个窗口无回调才判定（消除睡眠唤醒 / 长阻塞误报）；
  (b) 自愈只原地重建模拟器，PTY 与会话不动；(c) 隐藏期间哨兵继续有效，销毁路径负责停它。
- R5 TDD（先红后绿）+ 同步 spec + 不提交代码。

## Acceptance Criteria

- [x] knock 序列、间隔、同尺寸吸收 / 异尺寸取消 / 新序列取代旧序列 / 凭证 Drop 摘登记
  （`common::terminal::repaint` 9 条，`start_paused` 暂停时钟）；路由层 NotFound + 吸收 / 取消
  （`terminal::router` 2 条）；`cargo clippy --all-targets -D warnings` 与 `cargo fmt --check` 干净
- [x] 接回走 knock、会话已结束不发、失败不影响接回、降级开关退回 resize（`sessionAttach.test.ts` 7 条；
  `terminalApi.test.ts` 参数名；`TerminalViewBase.attach.test.tsx` 接回发 knock / 新建不发）
- [x] 改字号 / 换回调身份不重跑生命周期 effect（`TerminalViewBase.effectSplit.test.tsx` 2 条）
- [x] 暖集：LRU 容量与逐出（`webglRecovery.test.ts` 4 条）；暖集内切回不重建且强制 heal、超容量逐出、
  被逐出者切回 resume、隐藏中丢上下文只挂起、销毁摘除、晚注册入暖集、canvas no-op
  （`terminalRenderer.test.ts` 7 条）；视图 cleanup → hide / attach → show 同一个终端
  （`TerminalViewBase.hiddenDrain.test.tsx`）
- [x] stall：两窗口判定 5 条（`terminalWritePipeline.test.ts`）；重建只换模拟器、会话身份不变、
  条目失效时丢弃（`terminalEmulator.test.ts` 6 条）；可见 / 隐藏两条端到端路径且 `closeSession`
  零调用（`TerminalViewBase.stallRebuild.test.tsx` 2 条）；三条销毁路径停哨兵
  （`terminalCache.test.ts` 3 条）
- [x] `pnpm check:quick` 通过（34/34 护栏 + 改动文件单测；`cargo fmt --check`、`cargo clippy --all-targets -D warnings` 干净）
- [ ] 实机（用户验证）：① 接回后台运行的 agent TUI，屏幕与 TUI 一致；闪烁程度可接受，否则用
  `VITE_TERMINAL_REPAINT_KNOCK=0` 对比并反馈；② 来回切 3–4 个 GPU 终端 tab，切回无空白帧、
  无乱码（中文方块 / 字符错位）；③ agent 跑任务时合盖睡醒，会话不被重建。

## Implementation Notes（2026-12-19）

- **后端**：`common/terminal/repaint.rs`（`RepaintKnocks` 登记表 + `run_repaint_knock` 序列器）、
  `terminal/router.rs`（`knocks` 字段、`repaint_session`、`resize_session` 经登记表裁决、
  `with_live_sessions` 改为在 `new()` 之上构造）、`terminal/commands.rs::repaint_terminal_session`、
  `lib.rs` 注册。
- **knock 的取舍**：临时尺寸取**多一行**（全屏 TUI 中间帧与终帧几乎一致；无下溢）。裁决与下发
  同临界区（放锁再下发会让取消的序列把 PTY 留在临时尺寸上）。后台任务每跳整步进阻塞池
  （红线 3），等待用 tokio 定时器。
- **前端**：`utils/sessionAttach.ts`（`repaintLiveSession` + 降级开关）、`api/terminalApi.ts`
  （`repaintTerminalSession`）、`components/terminalEmulator.ts`（新文件：构造 / 接线 / 原地重建）、
  `TerminalViewBase.tsx`（505 → 473 行；主 effect 依赖收敛为会话身份，字体独立 effect 并依赖
  `rebuildCount`）、`terminalWritePipeline.ts`（两窗口）、`terminalCache.ts`（销毁路径停哨兵）、
  `shared/utils/terminal.ts` + `webglRecovery.ts`（暖集）。
- **测试如实注明**：假时钟无法表达「阻塞期间事件循环不转」，睡眠唤醒用例钉的是它的后半段
  （窗口到期后回调才到 ⇒ 不上报）；旧单窗口逻辑在该用例上确实失败。暖集的真实 GPU 行为
  （WKWebView 对移出文档的画布保留上下文、强制 heal 是否足够）只能实机验证。
- **未做（按 YAGNI 留给实机反馈）**：knock 期间暂缓向 xterm 写入以完全消除中间帧（TUI 重画耗时
  不可知，会引入固定延迟）；后端侧屏幕快照（无闪烁、与 TUI 无关，但是独立的大功能）。
- **Spec**：`backend/concurrency-guidelines.md` 新增「接回既有会话的整屏重绘 knock」；
  `frontend/api-layer.md` 新增「终端模拟器生命周期」+ fit/resize 处的交接说明；
  `frontend/state-management.md` 关闭确认契约处加两条指针。

## Non-Goals

- 窗口最小化时的吞吐（xterm 解析分片靠 `setTimeout(0)`，WebKit 节流 ⇒ 每会话约 64KB/s）—— 待实测
- 上一任务遗留的「切走 ≥ 3 分钟再切回」实机验证
