# 设计：Run/Debug 启动前保存并确保构建新鲜

> 目标任务：`11-24-automatic-compile-run-debug`。本设计只定义跨子任务的契约、边界和顺序；可独立交付的实现分别落在 `11-24-save-before-run-debug` 与 `11-24-run-debug-build-freshness`。

## 1. 设计结论

采用 **Run/Debug 启动前置（preflight）**，不采用每次保存触发跨语言全量编译：

```text
用户点击 Run/Debug
  → 校验启动请求互斥
  → 保存当前执行 Workspace 中所有可保存的 dirty 文件
  → 保存失败 / 未命名文件 / 路径不可执行：阻断
  → 按语言模块或 launch configuration 执行构建前置
  → 构建失败：阻断，保留编译输出
  → 成功：启动 Run 或 Debug
```

这同时解决两个不同的新鲜度来源：

1. **编辑器内存新鲜度**：脏缓冲区尚未写入磁盘；
2. **构建产物新鲜度**：磁盘源码已更新，但 binary/class 仍旧或污染。

不能只修其中一条：先构建后保存会编译旧文件；只保存不构建会运行旧产物。

## 2. 业界对照与采纳边界

| 产品 | 采纳的机制 | 不照搬的部分 |
| --- | --- | --- |
| VS Code | 调试启动可先执行 `preLaunchTask`；任务失败时不创建调试会话；语言扩展决定如何构建 | 不把所有语言的保存事件统一升级为完整构建；不假设所有项目都有统一 build 命令 |
| IntelliJ IDEA | Run/Debug Configuration 的 `Before launch` 可执行 Build；Build 失败时不进入目标进程 | 不把 Neeko 所有 task 都伪装成 IDE module build；仍由语言/项目构建系统负责命令 |

Neeko 的对应抽象是：已有 `LanguageModule.plan*`、`runNativeDebug`、Java `ensureJavaArtifacts` 和 DAP `preLaunchTask` 作为语言/配置级构建入口；新增的是跨入口的“先保存”门，以及对没有现成构建门的 Run 路径补齐语言实现，而不是一个通用编译器。

## 3. 边界与所有权

### 3.1 保存前置

- `editorStore` 是 dirty 内容的唯一事实源；不维护另一份 dirty 镜像。
- 新增 editor 域的命令式批量保存能力，按 `WorkspaceSession.key` 精确选取当前执行单元的 file tabs。
- 只保存 `isDirty === true`、命名、非只读、可写文件 tab；保存使用 tab 自带 `WorkspaceSession` 和 `filePath`，不从当前激活项目重新拼地址。
- untitled dirty tab 无法在无交互的 Run/Debug preflight 中完成 Save As：直接阻断并给出“请先保存文件”的通知；不弹出 Save As 后继续等待，也不允许运行旧磁盘内容。
- 单个保存失败立即让本次启动失败；失败 tab 保持 dirty。已成功保存的其它 tab 不回滚（文件写入不可事务化），下一次 preflight 只重试剩余 dirty tab。
- 同一 Workspace 的并发 Run/Debug 请求共用一个 in-flight save/preflight promise；第二次请求等待或被启动互斥拒绝，不重复写盘、不重复构建。

### 3.2 构建前置

- 内置 runner 的构建知识留在 `languages/<lang>/`，通用 `exec/` 只编排生命周期，不写语言分支。
- Debug native 的现有链路（Rust/Go）继续由 `runNativeDebug` 负责无头构建、产物解析和 DAP 启动；保存门必须在其之前。
- Java Run/Debug 继续共用 `ensureJavaArtifacts`；该闸门负责 Maven 一次性自愈、Gradle/无构建系统阻断和编译原文。
- Rust/Go Run 必须补对应的“运行前构建”语义，优先使用构建工具自身的增量检查/执行命令，不在 runner 中复制产物时间戳算法：Rust `cargo test` / `cargo run` 本身负责增量编译；Go `go test` / `go run` 本身负责增量编译。
- TS/JS Run 由 Vitest/包管理器执行；不额外猜测项目的生产 build 命令。其保存门仍保证测试读取磁盘最新内容。
- 普通 DAP 配置继续尊重用户显式 `preLaunchTask`；`session.rs` 已在启动适配器前执行并在非零退出时失败。新增统一保存门不能绕过或重复执行该配置命令。
- DAP 入口（工具栏配置/自动发现）也必须先经过保存门；如果没有当前文件/Workspace 上下文，按现有配置启动语义保存当前激活 Workspace 的 dirty 文件，无法解析 Workspace 时阻断并报错。

### 3.3 启动状态与错误

- Run/Debug 入口在异步 preflight 未完成前不创建 Task Console 目标进程，不创建 DAP 会话。
- 保存阶段展示轻量 info 状态；构建输出沿用 Task Console 或 DebugPanel Console 的既有归属。
- 保存错误必须包含文件名和失败原因；构建错误必须保留原始输出；失败通知不得声称“已启动”。
- 成功路径只允许从 preflight 的 `ok` 分支进入既有 `runTask` / `startWithConfig` / Java attach；不可在调用方另行绕过。

## 4. 数据流与接口形状

### 4.1 Editor 保存 seam

建议新增 editor 域公开的命令式动作（名称可在实现阶段按现有命名微调）：

```ts
type SaveWorkspaceResult =
  | { ok: true; savedTabIds: string[] }
  | { ok: false; reason: 'untitled' | 'read-only' | 'write-failed'; filePath: string; error?: string };

saveDirtyFilesForWorkspace(session: WorkspaceSession): Promise<SaveWorkspaceResult>;
```

该函数从 `editorStore` 快照读取 tab，逐个复用已有 `writeFileContent` / tab 更新语义；它必须位于 editor 域公开面，runner 只依赖注入的 `beforeStart`，不直导 editor 内部 store。

### 4.2 Runner 启动 seam

在 `TestActionContext` 或 launch 调用参数中注入：

```ts
interface RunDebugPreflight {
  saveDirtyFiles(): Promise<boolean>;
}
```

生产装配从 editor/app 公开动作提供该函数；纯 runner 测试注入成功/失败 fake。`runTarget` 和 `debugTarget` 共用同一个 preflight 编排点，避免 Run 与 Debug 只接一边。入口执行顺序固定为 `saveDirtyFiles → language plan/build → launch`。

若工具栏 Debug 配置入口不经过 `useRunActions`，则 `debugStore.start` / `debugEntry` 的公共启动 chokepoint 接收同一保存服务；不得只在 editor gutter 接线，否则用户从 TitleBar 启动仍会漏掉保存门。

## 5. 并发、取消与重复点击

- 同一项目同时只有一个 Run/Debug preflight；已有 Debug `isLaunching` 互斥和 TaskStore 同 config 去重必须保留。
- 保存批次不取消已开始的文件写入；用户第二次点击不启动第二批写入。
- 构建阶段使用现有语言实现；Native Debug 既有无头 build 不增加第二个并发 build。
- 当前任务不引入全局取消按钮。用户可通过既有 Task/DAP Stop 处理已成功启动的进程；preflight 失败是一次性终止。

## 6. 范围矩阵

| 入口 | 保存 dirty | 构建/新鲜度保证 | 本轮处理 |
| --- | --- | --- | --- |
| 编辑器 gutter Run（TS/Rust/Go/Java） | 必须 | 语言 plan；Rust/Go 依赖工具链增量构建，Java 共用 artifact gate，TS 由 Vitest | In |
| 编辑器 gutter Debug（Rust/Go/Java） | 必须 | Native 无头 build；Java artifact gate；DAP 启动前 `preLaunchTask` | In |
| TitleBar DAP Debug / 自动发现入口 | 必须 | 用户配置 `preLaunchTask` 或既有 DAP 入口构建语义 | In |
| TitleBar Task Runner 任意自定义 task | 不强制 | 用户明确执行的任意 task 不自动猜测编译语义 | Out（后续可加配置项） |
| 保存事件 | 不触发全量构建 | 只保存用户主动触发的修改 | Out |
| 未支持 Debug 的 TS/JS | 必须（Run） | 无 Debug | 按 Run 覆盖 |
| Python/其它仅 task 发现语言 | 取决于是否通过 DAP/runner 入口 | 不新增语言编译器 | Out |

## 7. 失败矩阵

| 阶段 | 行为 | 目标进程/会话 |
| --- | --- | --- |
| dirty 命名文件保存成功 | 继续构建/启动 | 尚未启动 |
| dirty untitled / read-only | 通知文件需先保存/不可写 | 不启动 |
| 保存写盘失败 | 通知文件 + 原因，保留 dirty | 不启动 |
| 构建退出非零 | 显示 stdout/stderr 尾部 | 不启动 |
| 构建产物缺失/歧义/Java 不可信 | 显示分类和修复指引 | 不启动 |
| 所有前置成功 | 进入现有 Run/Debug | 启动一次 |

## 8. 兼容与回滚

- 无数据库/IPC schema 迁移；主要是前端 editor/runner 编排。
- 旧的手动 Ctrl/Cmd+S 行为不变。
- 通过 feature-level seam 可先回滚 preflight 接线，保留单测和保存 helper，不影响已有文件保存。
- 现有 DAP `preLaunchTask` 不删除、不改名；其失败语义继续由后端权威执行。
