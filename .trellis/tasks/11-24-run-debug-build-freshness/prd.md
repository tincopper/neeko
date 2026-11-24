# Run/Debug 构建新鲜度与失败短路

## Goal

在编辑器内容已保存后，Run/Debug 按语言和项目构建系统执行正确的启动前构建或产物闸门；构建失败、产物缺失/过期/歧义时不得启动旧程序，并保留可读的构建证据。

## Background and Confirmed Facts

- VS Code 的调试可通过 `preLaunchTask` 执行用户/语言扩展提供的构建任务；任务非零退出时不启动调试会话。
- IntelliJ IDEA 的 Run/Debug Configuration 支持 `Before launch → Build`；构建失败时不进入运行/调试阶段。
- Neeko Rust/Go native Debug 已有 `runNativeDebug`：无头 build → 解析唯一 binary → DAP；失败会进入 DebugPanel console。
- Java 已有 `ensureJavaArtifacts`，Run 与 Debug 共用，检查 class 存在、ECJ 错误桩及可判定时的新鲜度；Maven 不可信产物最多自动编译一次，Gradle/无构建文件阻断。
- Rust/Go/TS Run 当前主要把语言命令交给 Task Console；Rust/Go 工具链命令本身具备增量编译能力，但必须在保存前置完成后才调用。
- DAP 普通配置的 `preLaunchTask` 在后端 `src-tauri/src/dap/session.rs` 执行；该命令是用户配置语义，不能被前端重复运行。

## Requirements

- R1. 所有支持的编辑器 Run/Debug 入口必须先等待父任务提供的保存前置完成，再进行 plan/build/DAP。
- R2. Rust/Go native Debug 继续使用现有无头构建与唯一产物解析；构建失败、无产物或多产物时不启动 DAP。
- R3. Java Run/Debug 必须继续共用 `ensureJavaArtifacts`；fresh/unknown 语义、Maven 一次编译、Gradle 指引和编译原文不得回归。
- R4. Rust/Go Run 在保存成功后调用各自工具链命令，由工具链负责增量编译；不得在通用 runner 中硬编码语言分支或伪造统一 artifact mtime 算法。
- R5. TS/JS Run 只保证保存后的文件被 Vitest 读取，不猜测通用生产 build 命令；无 Debug 能力保持不变。
- R6. TitleBar DAP 配置/自动发现入口必须使用保存前置；显式 `preLaunchTask` 仍仅由后端执行一次，失败阻断会话。
- R7. 构建/产物失败的错误在既有 Task Console 或 DebugPanel Console 可见；不得先创建目标进程再补错误。
- R8. 构建已由工具链/产物闸门判定可用时，不重复执行无条件的额外完整构建。
- R9. 保存前置、语言 build、DAP launch 的顺序和失败边界有自动化测试。

## Acceptance Criteria

- AC1. 保存成功后，Rust/Go/Java/TS Run 才创建 Task Console；保存失败时创建次数为 0。
- AC2. 保存成功后，Rust/Go Debug 才调用 native build；Java Debug 才进入 artifact gate/JDTLS/attach；保存失败时所有调用次数为 0。
- AC3. Rust/Go native build 非零、binary 缺失或歧义时，DAP session 创建次数为 0，DebugPanel 有错误摘要和构建输出。
- AC4. Java fresh artifact 的 `runBuild` 次数为 0；outdated/stub Maven 最多一次 build；编译失败不启动 JUnit/attach/JDTLS；Gradle 不调用 Maven。
- AC5. DAP `preLaunchTask` 成功后启动一次，失败后 session 表为空；前端不会重复调用该命令。
- AC6. TitleBar 和 gutter 两类入口均通过同一保存前置，重复点击不重复保存/构建/启动。
- AC7. worktree 只对当前执行 Workspace 构建，已有 workspace root 透传和路径安全契约不回归。
- AC8. `pnpm check:quick` 通过；新增测试覆盖成功、失败、无构建配置、旧产物保护和输出可见性。

## Scope

- In: runner launch preflight 接线、语言 Run/Debug 构建时序、DAP 入口接线、失败短路与测试。
- Out: 保存事件自动编译、Task Runner 任意自定义命令的隐式 build、Python/Node 新 Debug 能力、Gradle 自动编译策略重设计。
