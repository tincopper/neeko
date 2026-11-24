# Run/Debug 启动前确保使用当前源码

## Goal

用户在 Neeko 编辑代码后点击 Run/Debug，Neeko 必须先把当前执行 Workspace 的最新内容落到磁盘，再按语言/项目构建系统完成必要的增量构建或产物校验；前置失败时不得悄悄执行旧代码。

## Background and Confirmed Facts

- Neeko 的 Run/Debug 按语言模块实现，并非一个统一编译器。
- CodeMirror 编辑内容先进入 `editorStore` 的 file tab 脏缓冲区；当前没有把脏文件保存接入 Run/Debug 启动前置。Run/Debug 及构建读取工作区磁盘内容，因此仅补构建仍可能遗漏尚未保存的修改。
- Rust 与 Go 的 native Debug 在启动 DAP 前已有无头构建；Rust/Go Run 依赖各自工具链命令；Java 已有 Run/Debug 共用的 `ensureJavaArtifacts` 产物闸门。
- DAP `preLaunchTask` 是可选配置，由后端 `session.rs` 执行；未配置时不能假定存在统一构建命令。
- VS Code 的对应机制是语言扩展/任务提供构建并可由 `preLaunchTask` 在调试前执行；IntelliJ IDEA 的对应机制是 Run/Debug Configuration 的 `Before launch → Build`。两者共同点是构建失败不启动目标，而不是所有语言在每次保存时全量编译。

## User Decision

采用 Run/Debug 启动前置，不采用保存即全量编译：

1. 点击 Run/Debug 时自动保存当前执行 Workspace 中的脏文件；
2. 保存失败、未命名文件或不可写文件时取消本次启动，不提供继续运行旧代码的选项；
3. 保存成功后按语言/项目构建系统执行已有的按需构建或产物闸门；
4. 只有前置全部成功才创建 Task Console 进程或 DAP 会话。

## Requirements

- R1. Run/Debug 启动前必须处理当前执行 Workspace 的脏编辑器文件；构建和运行只能基于已保存到磁盘的内容。
- R2. Run/Debug 不得在已知源码更新但构建失败、产物缺失/过期/污染或产物无法唯一定位时继续启动旧产物。
- R3. 构建与启动必须有明确成功/失败边界；失败时保留可读的编译输出或错误原因，且失败前不创建目标进程/调试会话。
- R4. 构建知识必须尊重语言及项目构建系统，落在语言模块或用户显式的 DAP `preLaunchTask`，禁止一个硬编码命令覆盖所有语言/环境。
- R5. 顺序固定为“保存 → 构建/产物检查 → 启动”；同一 Workspace 的并发请求不得重复写盘、重复构建或重复启动。
- R6. 构建已由工具链增量机制或产物闸门判定可用时，不额外执行无条件完整构建；保存事件本身不触发全量构建。

## Scope

- 编辑器 gutter 的 TS/JS、Rust、Go、Java Run；Rust/Go/Java Debug。
- TitleBar DAP 配置与自动发现入口的保存前置；显式 `preLaunchTask` 仍由后端唯一执行。
- 当前 Workspace/worktree 隔离、保存失败短路、构建失败短路及错误可见性。
- 子任务 `11-24-save-before-run-debug` 负责保存门；子任务 `11-24-run-debug-build-freshness` 负责构建/启动门。

## Acceptance Criteria

- AC1. 未保存的命名文件在 Run/Debug 启动前自动落盘；保存失败、未命名或不可写文件时，Task/build/DAP 调用次数均为 0，并显示文件与原因。
- AC2. 只保存当前执行 Workspace 的脏文件；主仓与其它 worktree 的 dirty tab 不被误写。
- AC3. 保存成功后才进入语言 plan/build；构建失败、产物缺失/歧义/不可信或 DAP `preLaunchTask` 非零时，不启动目标程序/调试会话。
- AC4. 构建证据在对应 Task Console 或 DebugPanel Console 可见；Java 编译失败包含编译器原文，native Debug 保留构建输出。
- AC5. Java fresh artifact 路径零额外构建；Maven 不可信产物最多自动编译一次；Gradle/无构建文件遵循既有阻断策略。
- AC6. Rust/Go Run 使用各自工具链增量编译语义，Rust/Go native Debug 继续使用现有无头构建与唯一产物解析；TS/JS Run 不猜测通用生产 build 命令。
- AC7. 同一 Workspace 的并发 Run/Debug 请求不重复保存、构建或启动；既有 Task/DAP 互斥语义不回归。
- AC8. 自动化测试覆盖保存成功/失败、Workspace 隔离、并发、语言构建成功/失败、旧产物保护、DAP `preLaunchTask` 失败；最终 `pnpm check:quick` 通过。

## Out of Scope

- 不引入脱离语言/构建系统的通用编译器。
- 不把每次保存变成跨语言、跨项目的全量构建触发器。
- 不强制 Task Runner 任意自定义命令自动保存或自动猜测编译步骤。
- 不新增 Python/Node Debug 能力，不重设计 Gradle 自动编译策略。
