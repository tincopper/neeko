# T8 Design

- 传输：`terminal_drain_wait_multi` 返回二进制帧（id_len/id/data_len|MAX/data，小端），零 JSON/base64。
- 唤醒：`MULTIPLEX_NOTIFY`（`notify_waiters + notify_one`）在任意 drain push/close 时唤醒等待者；
  `MULTIPLEX_EPOCH` 自增只由前端显式 `terminal_drain_multi_wake` 触发，挂起请求立即返回空帧，
  前端循环据此用最新 eligible 会话集重启，避免新会话等待 25s 超时。
- 前端全局循环：module级 consumers + 单 async 循环；eligible = 未 disposed/closed/paused 且
  `pendingWrites < MAX_IN_FLIGHT_WRITES`；循环 await `drainTerminalWaitMulti(ids, 25s)` 解析帧分发；
  error 退出不自动重启（防止 IPC 故障时热循环），正常无 eligible 退出由下一次注册/resume/digest 重启。
- 写入流水线：队列切片 + inFlight=1；`term.write(slice, cb)` 回调后清 stall、`onDigested`、若还有队列
  `setTimeout(0)` 让出再发下一片；`pendingWrites = inFlight + queue.length`。
