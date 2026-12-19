# 终端可见性策略：隐藏终端无损消费（切 tab 内容重叠回归）

> 来源：用户报告「切换 tab 时 agent CLI 终端内容重叠、不是实时，要手动拖动改变区域大小才恢复」。
> 用户要求：从第一性原理审视终端 xterm 内容展示方案，做方案级改进，而不是只修这个问题点。
> 回归引入点：`8d100c3e`（2026-12-17，T6 `12-17-perf-t6-ipc-main-thread`）在切走 tab 时把 drain 切到分离态并暂停消费。

## Goal

把「终端可见性」在内容展示链路里的作用面收敛到正确的边界：**可见性只允许影响「是否绘制」与
「拉取时延」，不允许影响「字节完整性」**。切走的 tab 无损继续消费 PTY 输出（后端按时延预算
批量放行，开销有上界），分离态只属于「关 tab + 后台运行」。同时让全局 drain 循环具备失败自愈。

## Requirements

- R1 **无损不变式**：tab 切走（卸载 / cacheKey 切换）不暂停消费、不切分离态；隐藏期间到达的
  输出按序全量写入 xterm。Local / WSL / SSH 三端一致。
- R2 **分离态归属**：`detach_terminal_session(id, true)` 的唯一写入点恢复为
  `terminalCache.destroyCache(keepSession)`（见 `.trellis/spec/frontend/state-management.md`
  关闭确认契约）；视图层不再触碰分离态。
- R3 **隐藏会话开销有上界**：隐藏会话的拉取频率不随输出帧率线性增长 —— 时延预算 / 体量阈值
  由后端单点裁决并在常量上定义；大量输出（体量达标）不受预算限速，背压语义不变（缓冲 512KB）。
- R4 **即时回归**：隐藏 → 可见的切换在一次 wake 往返内清空该会话积压。
- R5 **兼容**：`VITE_TERMINAL_DRAIN_POLL=1` 轮询回退仍然无损；IPC 协议变更双端同步、帧格式不变。
- R6 **韧性**：全局多路复用循环在单次拉取失败后退避重试，而不是停摆到下一次无关唤醒。
- R7 **删除错误原语**：通用 drain 调度器的 `pause()/resume()`（T6 专为隐藏 tab 引入，现已无调用方，
  且语义本身就会让 TUI 丢字节或被背压冻住）一并删除；终端侧改用语义明确的 `hide()/show()`。
- R8 TDD（先红后绿）+ 同步 spec（终端 drain 场景 + 关闭确认契约处加指针）。

## Acceptance Criteria

- [x] 切走 tab：`detach_terminal_session` 零调用；隐藏会话仍留在多路请求集合；隐藏期间的输出
  照常写入终端（`TerminalViewBase.hiddenDrain.test.tsx`，3 条）
- [x] 隐藏会话的请求带后台标记；切回后标记清除且触发 wake（`terminalDrainMultiplex.test.ts`）
- [x] 后端：后台会话数据在时延预算与体量阈值达标前不放行；任一后台会话达标即整体放行；
  前台会话不受影响；到期即使没有新 push 也按时返回（`common::terminal::drain` 单测 +
  `router::drain_wait_multi` 映射用例）
- [x] 全局循环在拉取失败后按退避重试并恢复消费（`terminalDrainMultiplex.test.ts`）
- [x] 通用调度器无 `pause/resume`；既有 `drainLoop` / terminal / TerminalAttach 测试全绿
- [x] `cargo test`（drain + router：38 条，并行 5 轮稳定）、terminal/task vitest 套件
  （31 文件 269 条）、`pnpm check:quick`（32/32 护栏）通过
- [ ] 实机（用户验证）：agent TUI 运行中切走 ≥ 3 分钟再切回，屏幕与 TUI 一致、无重叠、持续实时更新

## Implementation Notes (2026-12-19)

- 前端：`terminalDrainMultiplex.ts`（`TerminalDrainControl`：`hide` / `show`；请求带 `backgroundIds`；
  集合比对含标记 ⇒ 标记变化也会 wake；失败退避重试 `DRAIN_RETRY_MIN_MS`/`MAX_MS`）、
  `terminalApi.ts`（`drainTerminalWaitMulti(sessionIds, backgroundIds, timeoutMs)`）、
  `TerminalViewBase.tsx`（cleanup → `hide()`，attach → `show()`，删除 `detachDrainQuietly`）、
  `terminalCache.ts` / `strategies/types.ts`（`drainControl` 类型）、
  `shared/utils/drainLoop.ts`（删除通用 `pause` / `resume`）。
- 后端：`common/terminal/drain.rs`（`BACKGROUND_FLUSH_DELAY` 500ms / `BACKGROUND_FLUSH_BYTES` 64KB、
  `DrainBuffer.oldest`、`wait_drain_multi` 三元组 + 批放行 + 到期自查）、`terminal/router.rs`、
  `terminal/commands.rs`（`background_ids` 参数）、`terminal/manager.rs`（测试钩子）。
- 测试：后端时延预算用例跑在 tokio 暂停时钟上（`Cargo.toml` 新增 `[dev-dependencies] tokio
  test-util`，`Cargo.lock` 未变）；`MULTIPLEX_EPOCH` 是进程级静态量，并行用例会互相 wake，
  断言数据的用例统一「空返回就重试」。
- Spec：`.trellis/spec/backend/concurrency-guidelines.md` 新增「终端可见性策略」场景；
  `.trellis/spec/frontend/state-management.md` 分离态契约处加「切走 tab ≠ 关 tab」。

## Non-Goals（本任务不做，见 design.md「后续候选项」）

- 「后台运行 → 接回」路径的整屏重绘（该路径按设计是有损尾部，属另一类问题）
- `TerminalViewBase` 单 effect 的职责拆分、WebGL 暖集、stall 哨兵策略

> 以上四项已由后续任务 `12-19-terminal-reattach-repaint-selfheal` 落地（同日，未提交）。
