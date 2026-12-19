# Design — 终端可见性策略：隐藏终端无损消费

## 1. 第一性原理：内容展示链路的三条公理

终端屏幕的本质是**对完整有序字节流的 fold**：

```
app/TUI ──► PTY ──► reader 泵(合流≤16ms/背压) ──► SessionDrain(512KB 有界)
        ──► IPC 多路 long-poll ──► 写入流水线(64KB 切片) ──► xterm 解析器(屏幕+回滚 = 模拟器状态)
        ──► 渲染器(WebGL/Canvas) ──► 像素
```

- **A1 无损**：模拟器状态 `S_n = f(S_{n-1}, byte_n)`。字节流一旦有缺口，模拟器状态与 app 自己
  认为的「我画了什么」永久错位 —— TUI 只做差量重绘，缺口之后它只会重画它认为变过的行。
- **A2 背压而非丢弃**：消费慢时压力逐级回传（内核 PTY 缓冲 → 泵暂停读 → app 阻塞在 write），
  结果是慢，不是错。
- **A3 可见性只门控绘制与时延**：绘制是状态的纯函数，不可见时可以完全不做；解析可以**推迟**
  （在缓冲上界内），但绝不能跳过或抽稀。

## 2. 现状对照

| 环节 | 现状 | 对照公理 |
| --- | --- | --- |
| 可见终端：泵 → drain → xterm | 有界 + 背压 + long-poll 即时拉 | 符合 A1/A2 |
| 隐藏终端（切走的 tab） | cleanup：`pause()` + `detach(id, true)`；后端转「只留尾部 256KB、丢最旧」 | **违背 A1/A3** —— 本 bug |
| 切回时 fit 的 resize | 尺寸不变；macOS 实测同尺寸 `TIOCSWINSZ` 不发 SIGWINCH | 无法自愈（只有真改尺寸才逼出整屏重绘） |
| 隐藏终端的绘制 | WebGL suspend + DOM detach + xterm IntersectionObserver 暂停门 | 符合 A3（不绘制） |
| 分离态的写入点 | spec 规定唯一写入点是 `destroyCache(keepSession)`，T6 在视图层多开了一处 | 违反既有契约（同一事实两个 owner） |
| 全局多路循环（T8） | 单次 `drain_wait_multi` 失败即 `failed=true` 退出，不重试；恢复只靠下一次无关 wake | 全部终端的单点故障 |
| 通用调度器 `pause/resume` | T6 专为隐藏 tab 引入；修掉 R1 后无调用方；语义本身=丢字节或背压冻住 | 应删除的错误原语 |

根因复盘：agent TUI 的状态行 / spinner 每秒都在输出，隐藏约 1–2 分钟即超过 256KB 开始丢字节；
切回后 xterm 吃到有缺口的流 → 内容重叠、局部永不更新。

## 3. 目标状态矩阵

| 状态 | 解析 | 绘制 | 拉取策略 | 谁写这个状态 |
| --- | --- | --- | --- | --- |
| visible | 即时 | 是 | long-poll 即时（前台标记） | 视图 attach → `show()` |
| hidden（tab 开着未显示） | 即时、无损 | 否 | **时延预算**：后端 hold 到「最旧字节龄 ≥ T」或「体量 ≥ S」，按批放行 | 视图 cleanup → `hide()` |
| detached（tab 已关、进程后台跑） | 无模拟器 | 否 | 后端只留尾部（现状不变） | 仅 `destroyCache(keepSession)` |

关键区别：**hidden ≠ detached**。hidden 的模拟器还在，必须无损；detached 没有模拟器，才有损。

## 4. 设计决策

### D1 控制面：`hide()/show()` 取代 `pause()/resume()`

- 终端 drain 控制面 `TerminalDrainControl`（`features/terminal/api/terminalDrainMultiplex.ts`）：
  `onWake / onWriteDigested / hide / show / dispose`。`hidden` 只影响请求里的后台标记，**不影响
  是否进入请求集合**（`isEligible` 不再看可见性）。
- `TerminalViewBase`：cleanup → `drainControl.hide()`；attach（复用 cache entry）→ `drainControl.show()`；
  两处 `detach_terminal_session` 调用删除，`detachDrainQuietly` 随之删除。
- 通用 `DrainScheduler.pause/resume`（`shared/utils/drainLoop.ts`）删除，连同 4 条「隐藏 tab」用例。

### D2 时延预算放后端，不放前端

三个理由：

1. **信息在哪策略就在哪**：缓冲里有多少字节、最旧字节多龄，只有后端知道；前端只能靠定时器猜。
2. **零集合抖动**：前端定时器方案里，隐藏会话每次到点都要「进集合 → 拉一次 → 出集合」，每次抖动
   = wake + 重发两次 IPC；后端策略下隐藏会话常驻请求集合，不抖动。
3. **不受 webview 定时器节流影响**：窗口最小化/被遮挡时 WebKit 节流 DOM 定时器，前端慢车道会
   停摆 → 缓冲填满 → 背压冻住 TUI；tokio 定时器不受影响。

### D3 协议：请求携带后台标记（无状态）

`terminal_drain_wait_multi(session_ids, background_ids, timeout_ms)`，`background_ids ⊆ session_ids`。
标记随请求走而不是存成后端状态：请求集合是唯一事实源，不存在「标记与集合错位」的第二份状态。
帧格式不变。

### D4 后端放行规则（`common/terminal/drain.rs`）

- `DrainBuffer` 记录 `oldest: Option<Instant>`（缓冲从空变非空的时刻；`take_all` 清空）。
- 常量：`BACKGROUND_FLUSH_DELAY = 500ms`、`BACKGROUND_FLUSH_BYTES = 64KB`。
- 后台会话「就绪」= `len ≥ S` 或 `age ≥ T`。**任一后台会话就绪 ⇒ 整批放行**（本帧里所有有数据的
  后台会话一起取走）：放行后它们同时清空，下一轮起点对齐，返回次数收敛到 ≤ 1/T，而不是每个会话
  各自到期各触发一次（最坏 N/T）。大量输出靠体量阈值立即放行，吞吐不被预算限速。
- 等待上限 = `min(剩余超时, 最早后台到期时刻)`；等待到期回循环顶自查而不是直接返回
  （没有新 push 也要按时放行）。前台会话行为不变。
- 体量阈值 64KB ≪ 缓冲 512KB ⇒ 后台会话不会因预算触发泵背压。

### D5 全局循环韧性

`ensureLoop` 的拉取失败分支从 `failed=true; break` 改为**退避重试**（250ms 起、翻倍、封顶 5s，
成功后复位）。保留 debug 日志；仍尊重 `loopGeneration`（`__reset…ForTest` / HMR 可终止）。
它现在是全部终端的唯一消费通道，不能一次失败就停摆到用户下次切 tab。

### D6 兼容

- `VITE_TERMINAL_DRAIN_POLL=1` 回退：`createTerminalDrainTransportScheduler` 给轮询调度器包一层
  `hide/show` 空实现（轮询本身定频且无损）。
- Local / WSL / SSH：标记经 `router.drain_wait_multi` 统一解析 owner，三端同构。
- `agentAutoLaunch` 的 `outputActivity` 在隐藏时最多晚 T 更新，只会让 `waitForAgentReady` 多等，
  不影响正确性。

## 5. 验证策略

- 前端：`TerminalViewBase.hiddenDrain.test.tsx`（已红，3 条）→ 绿后补后台标记断言；
  `terminalDrainMultiplex.test.ts` 新增 hide/show、退避重试用例；`drainLoop.test.ts` 删 4 条隐藏 tab 用例；
  `TerminalViewBase.attach` / `TerminalAttach` 的 payload 断言随协议更新。
- 后端：`cargo test common::terminal::drain` —— 预算前不放行 / 到期放行 / 体量放行 / 整批放行 /
  前台不受影响 / 无 push 按时返回 / 既有 22 条保持绿。
- 收尾：terminal vitest 套件 + `pnpm check:quick`。
- **实机验证只能由用户完成**（无 GUI 自动化）：agent TUI 运行中切走 ≥ 3 分钟再切回。

## 6. 后续候选项（本任务不做，逐条给出判断）

1. **「后台运行 → 接回」的整屏重绘**：该路径按设计是有损尾部（无模拟器），接回后新 xterm 吃到缺口流，
   与本 bug 同类表现。业界做法是 SIGWINCH knock（先改到临时尺寸、间隔后改回，tmux 同款）逼 TUI 整屏
   重绘。代价是接回瞬间闪一下、回滚区多两份整屏副本；且需实机确认目标 TUI 对同尺寸两次 SIGWINCH 的
   行为。建议单独立项实机验证后再做。
2. **`TerminalViewBase` 单 effect 拆分**：会话生命周期与字体/回调等瞬态 props 混在一个 effect，
   改字号会让**可见**终端走一遍 cleanup/setup（DOM detach + WebGL suspend/resume）。属性能/健壮性重构，
   与本 bug 无关。
3. **WebGL 暖集（LRU）**：每次切回都销毁重建 GL 上下文（shader 编译 + 图集重栅格化）。可保留最近 K 个
   终端的 GL 不挂起，受上下文配额约束。纯优化，风险在配额。
4. **stall 哨兵会杀会话**：12s 无 parse 回调即 `refreshTerminalEntry` → `closeIfOwned` 杀掉 PTY。对 agent
   会话这是毁灭性动作；误触发条件（主线程长阻塞且定时器顺序不利）目前看很窄，但值得复核。
5. **窗口最小化时的吞吐（待实测）**：xterm 的解析分片靠 `setTimeout(0)` 调度，窗口不可见时 WebKit 节流
   定时器 → 每会话吞吐可能被压到约 64KB/s，重输出的隐藏 TUI 会被背压限速。是推测，需实测后再决定。

## 7. 风险

- 协议变更双端同步：前端先发 `backgroundIds` 而后端未更新（或反之）只发生在开发期热更新瞬间，
  后端 serde 对缺字段报错 → 循环退避重试（D5）而不是停摆；提交为一个原子变更。
- 后台批放行增加了隐藏会话的数据驻留（≤ T 或 ≤ S 字节，仍远低于 512KB 上界）。
- 删除通用 `pause/resume`：已确认无生产调用方（仅 `TerminalViewBase`），`taskRunner` 不使用。
