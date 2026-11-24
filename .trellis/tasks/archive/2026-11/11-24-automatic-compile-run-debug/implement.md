# 实施计划：Run/Debug 启动前保存并确保构建新鲜

> 先完成两个子任务的独立实现，再由父任务做跨入口集成检查。实现阶段必须先启动对应 child task；父任务保持规划状态，不直接作为代码落点。

## 0. 前置与任务顺序

- [ ] 复核 `prd.md`、`design.md` 与子任务 PRD，确认“自动保存脏文件 → 构建/新鲜度门 → 启动”的顺序不变。
- [ ] 启动 `11-24-save-before-run-debug`，完成并验证保存服务；其公开 seam 是 `runner` 的注入依赖。
- [ ] 启动 `11-24-run-debug-build-freshness`，在保存 seam 可用后完成语言/配置构建门接线。
- [ ] 子任务完成后回到父任务，检查所有 Run/Debug 入口没有绕过 preflight。

## 1. 子任务 A：保存启动前脏缓冲区

落点与检查重点详见 `../11-24-save-before-run-debug/implement.md`。

- [ ] 增加 workspace-scoped dirty file save helper，复用 editor 既有写入与 tab 更新逻辑。
- [ ] 命名 dirty 文件批量保存；untitled/read-only/写入失败阻断。
- [ ] 同一 workspace 的并发请求串行/复用；不重复写盘。
- [ ] 暴露 runner 可注入的 `beforeStart` seam，不让 runner 深导 editor store。
- [ ] 测试 dirty/clean/untitled/read-only/write-failure/concurrent 等状态。

## 2. 子任务 B：构建/产物新鲜度

落点与检查重点详见 `../11-24-run-debug-build-freshness/implement.md`。

- [ ] Run/Debug 的所有支持入口先调用保存 seam。
- [ ] Rust/Go native Debug 保持现有无头构建；确保保存完成后才 build。
- [ ] Rust/Go Run 依赖工具链增量构建命令，保存完成后才进入 Task Console。
- [ ] Java Run/Debug 复用 `ensureJavaArtifacts`，保存完成后才检查/编译。
- [ ] DAP TitleBar/自动发现入口接入同一保存前置；保留用户 `preLaunchTask`，不重复执行。
- [ ] TS/JS Run 只保证保存，不猜测通用生产 build 命令。
- [ ] 构建失败/产物错误不得进入目标进程；错误输出可见。

## 3. 父任务集成验证

- [ ] 静态检索所有入口：`runTarget`、`debugTarget`、`DebugRunButton` 的 `start/debugEntry`、语言 `plan*`、Java attach/JDTLS 及 DAP `startWithConfig`，确认没有绕过保存门。
- [ ] 测试保存顺序：save → build/plan → run/debug；保存失败时 build/run/debug 均未调用。
- [ ] 测试重复点击：同一 Workspace 不重复保存/构建/启动；既有 Task/DAP 互斥仍生效。
- [ ] 测试 worktree：只保存当前 active Workspace 的 dirty tabs，不能保存主仓或其它 worktree 的内容。
- [ ] 测试 Java 已有 artifact gate 不回归：fresh 零构建；outdated/stub Maven 自愈；Gradle 阻断。
- [ ] 测试 DAP `preLaunchTask`：命令执行失败不建会话；成功后只启动一次。
- [ ] 更新必要 spec：若新增长期契约，补 `.trellis/spec/frontend/` 的 Run/Debug 或编辑器保存条目；不在多个文档复制同一红线。

## 4. 验证门禁

开发过程中只跑针对性测试观察红绿；全部改动完成后按仓库要求只收尾执行一次：

- [ ] 子任务单测（前端 runner/editor 相关）
- [ ] `pnpm check:quick`
- [ ] 必要时按任务要求补 Rust 相关检查；不主动跑完整 `pnpm check`
- [ ] 手工验证：
  - 编辑 Rust/Go/Java 文件但不手动保存，点击 Run/Debug，确认先落盘再构建；
  - 构造编译错误，确认不启动旧 binary/class 且错误显示在对应 Console；
  - 修复后再次点击，确认成功使用新产物；
  - worktree 下重复验证；
  - TitleBar DAP 配置带/不带 `preLaunchTask` 各验证一次。

## 5. 风险与回滚点

- 保存 helper 与 runner 接线分离：保存逻辑错误可独立回退，不影响手动保存。
- 构建门按语言回退：若某语言缺少可靠的 artifact 判据，使用其原生增量构建命令，不在通用层伪造新鲜度；不允许失败时静默启动旧显式产物。
- UI 层不新增全局 dirty 镜像；所有 dirty 判定回读 `editorStore`。
- 任何失败都在进入既有 `runTask` / `startWithConfig` 前返回，防止半启动会话。
