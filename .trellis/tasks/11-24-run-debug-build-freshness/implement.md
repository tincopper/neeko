# 实施计划：Run/Debug 构建新鲜度与失败短路

## 0. 前置

- [ ] 读根 `AGENTS.md`、`src/AGENTS.md`；若改 Rust 读 `src-tauri/AGENTS.md`。
- [ ] 读 `.trellis/spec/frontend/state-management.md`、`api-layer.md`、`unit-test/frontend-testing.md`、`.trellis/spec/backend/dap-domain.md`、`command-execution.md`。
- [ ] 先确认 `11-24-save-before-run-debug` 的公开保存 seam 与测试已可用。

## 1. Gutter Run/Debug 时序

- [ ] 为 `runTarget` / `debugTarget` 接入统一保存前置；保存失败不调用任何语言 plan/build/DAP。
- [ ] 保持 Debug pending/console 归属正确，不在保存失败时创建假的 DAP session。
- [ ] 保持 `runNativeDebug` / Java artifact gate 内部不重复保存。
- [ ] 补 Run/Debug 顺序与失败测试。

## 2. 各语言 Run/Debug

- [ ] Rust/Go native Debug：验证 save resolve 先于 `runNativeBuild`，不改现有命令/产物解析。
- [ ] Rust/Go Run：保存 resolve 后才进入 `plan*` 与 TaskStore；依赖 cargo/go 自身增量编译，不新增无条件重复 build。
- [ ] Java：保存 resolve 后进入 `ensureJavaArtifacts`；维持 fresh 零构建、Maven 一次自愈、Gradle 阻断和原文错误。
- [ ] TS/JS：保存 resolve 后运行 Vitest；不添加通用生产构建命令。
- [ ] worktree：所有 build/run cwd 继续走现有 `runCwdOf`/Workspace 单源。

## 3. TitleBar DAP 与配置前置任务

- [ ] 在 `DebugRunButton` / debug store 公共启动链接入保存门，覆盖 start、debugEntry、startWithConfig、rerun 和 Java 独立链。
- [ ] 后端 `preLaunchTask` 保持唯一执行；前端不把它转成额外 Task Console。
- [ ] 后端失败时 session 表为空、console 有错误；成功只启动一个会话。
- [ ] 补配置入口成功/失败/无 preLaunchTask 的测试。

## 4. 构建失败证据

- [ ] native Debug 复用 `failDebugSession` 的 stderr/stdout 尾部；不要新造错误存储。
- [ ] Java gate 失败复用既有 debug/Run 出口；错误含状态和下一步。
- [ ] Run 构建错误保留 Task Console 输出并结束结果占位；不让 UI 误报成功。

## 5. 验证

- [ ] 先跑 runner 相关 Vitest 与 DAP 相关 Rust 单测观察红绿。
- [ ] 执行静态检索确认没有 runner 深导 editor store，也没有第二套 Java/Rust/Go 构建判定。
- [ ] 收尾只执行一次 `pnpm check:quick`。
- [ ] 手工：未保存 Rust/Go/Java 文件点击 Run/Debug；构建错误；修复后再次运行；worktree；TitleBar 配置带/不带 preLaunchTask。
