# Implement — 终端可见性策略：隐藏终端无损消费

> 分三段推进，每段独立可停：Stage 1 单独即可修复用户报告的 bug；Stage 2 把 T6 的省电意图
> 用正确的方式做回来；Stage 3 是韧性收尾。全程 TDD（先红后绿），单文件红绿反馈用单测，
> 收尾只跑一次 `pnpm check:quick`。
>
> 状态（2026-12-19）：三段全部完成，未提交；待用户实机验证。

## Stage 1 · 前端无损不变式（修复 bug）

- [x] 1.1 `terminalDrainMultiplex.ts`：consumer 的 `pause/resume` → `hide/show`；导出
  `TerminalDrainControl`；`createTerminalDrainTransportScheduler` 给轮询回退包 `hide/show` 空实现。
- [x] 1.2 `TerminalViewBase.tsx`：cleanup → `drainControl.hide()`；attach → `drainControl.show()`；
  删除 `detachDrainQuietly` 与 `detachTerminalSession` import；cleanup 处写明无损不变式与根因。
- [x] 1.3 `terminalCache.ts` / `strategies/types.ts`：`drainControl` 类型改为 `{ hide; show }`。
- [x] 1.4 验证：`TerminalViewBase.hiddenDrain.test.tsx` 3 条转绿；`TerminalViewBase.attach` 的
  payload 断言随协议补 `backgroundIds: []`。

## Stage 2 · 后端时延预算（隐藏会话按批放行）

- [x] 2.1 后端 Red：`drain.rs` 新增用例 —— 预算前不放行 / 到期放行 / 体量放行 / 任一就绪整批放行 /
  前台不受影响 / 无 push 按时返回。**偏差**：为了不真等 500ms 且不受 CI 负载影响，用例跑在
  tokio 暂停时钟上（`start_paused`），`Cargo.toml` 新增 `[dev-dependencies] tokio = { features =
  ["test-util"] }`（`Cargo.lock` 未变）；因此 `DrainBuffer.oldest` 用 `tokio::time::Instant`
  （无运行时的 reader 线程回落系统时钟）。
- [x] 2.2 后端 Green：`DrainBuffer.oldest`、`BACKGROUND_FLUSH_DELAY/BYTES`、`background_ready`、
  `background_deadline`；`wait_drain_multi` 接 `&[(id, drain, hidden)]`，批放行 + 到期自查等待。
- [x] 2.3 接线：`router.drain_wait_multi(session_ids, background_ids, timeout)`；命令增
  `background_ids`；`manager.rs` 加测试钩子 `register_drain_for_test`，补路由层映射用例。
- [x] 2.4 前端：`drainTerminalWaitMulti(sessionIds, backgroundIds, timeoutMs)`；multiplex 请求带
  `backgroundIds`，集合比对含标记（标记变 ⇒ wake，不需要单独的 force）；`hiddenDrain.test` 补
  「切走后带后台标记 / 切回后清除」断言。
- [x] 2.5 验证：`cargo test --lib -- common::terminal::drain terminal::router` 38 条，并行 5 轮稳定。

## Stage 3 · 韧性与删错误原语

- [x] 3.1 multiplex 拉取失败退避重试（250ms 起翻倍、封顶 5s）：单测 reject 两次后恢复消费、
  退避期间全部注销则不再发请求。
- [x] 3.2 删除 `shared/utils/drainLoop.ts` 的 `pause/resume` 与 `drainLoop.test.ts` 的 4 条
  「隐藏 tab」用例。

## 收尾

- [x] 4.1 `pnpm check:quick`：32/32 护栏 + 改动文件单测（首轮 `lint_fe` 报新文件的 prettier 格式与
  `render` 返回值命名，修正后通过）。
- [x] 4.2 同步 spec：`backend/concurrency-guidelines.md` 新增「终端可见性策略」场景；
  `frontend/state-management.md` 分离态契约处加指针。
- [x] 4.3 `add_session.py --no-commit` 记录会话；未提交代码。

## 实施中确认的事实

- **测试间串扰**：`MULTIPLEX_EPOCH` 是进程级静态量，并行用例里任何 `notify_multiplex()` 都会把
  别的用例的等待叫醒并空返回（这正是前端的 wake 语义）。既有 `wait_drain_multi_returns_chunk_from_any_session`
  本就有这个潜在竞态；现在断言数据的用例统一「空返回就重试」（`next_chunks` 辅助 / 路由用例的 loop）。
- **同尺寸 resize 无 SIGWINCH**：本机 macOS 实测 `TIOCSWINSZ` 尺寸不变时前台进程组收不到信号
  （计数 1→1→1），尺寸真变才收（2、3）—— 切回时的 fit resize 逼不出 TUI 整屏重绘，这是丢字节后
  无法自愈的直接原因。

## 回滚点

- Stage 1 后即可停：隐藏终端即时无损消费（回到 T6 之前的消费行为，保留 T8 多路复用与切片）。
- Stage 2 的协议变更与前端调用在同一提交内原子落地，不拆分提交。
