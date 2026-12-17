# T6 IPC 大载荷与主线程阻塞收口

> 父任务：`.trellis/tasks/12-16-perf-main-thread-audit`（对应审计 `analysis.md` §A/§E）

## Goal

按审计结论收口 IPC 层的结构性问题：越界大载荷（红线 4）、同步 command 阻塞主线程、
事件扇出重复 IPC、终端 drain 冗余与隐藏会话常驻。

## Requirements

- R1 **红线 4：`read_file_content` 单次返回 ≤2MB**（`src-tauri/src/file/commands.rs:155-171`）：
  超限改分页/二进制流或前端按需分块，附后端 + 前端单测与超限路径测试。
- R2 **同步 `#[tauri::command]` 异步化**：`refresh_git_info` / `save_config` / `lsp_get_server_logs`
  等重 IO 命令移入 `spawn_blocking`/async（遵守红线 3）。
- R3 **`git-status-snapshot` 监听者收敛**（4 → 1）：单一订阅/分发层，避免大快照 ×4 序列化。
- R4 **终端 drain 收敛**：去掉每 chunk 额外 `terminal_drain`（单 chunk 字节上限内合并）；
  隐藏/非活动终端不常驻 drain（复用可见性/会话态，不破坏 long-poll 协议与 credit 语义）。
- R5 审计 §A 其余 P1 项（`refresh_git_info` 等）逐项确认/落单。

## Acceptance Criteria

- [ ] `read_file_content` 超限行为有单测（≥2MB 不整包 JSON 返回）
- [ ] 目标同步 command 不再阻塞主线程（审计方法复测）
- [ ] `git-status-snapshot` 订阅者数量收敛并有单测/断言
- [ ] 终端 drain 冗余 IPC 消除且协议测试保持绿
- [ ] `pnpm check:quick` + 相关 Rust 测试通过

## Notes

逐项拆子任务执行亦可；每项改动独立验证、独立回滚。
