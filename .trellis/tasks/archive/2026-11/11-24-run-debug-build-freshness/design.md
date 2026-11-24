# 设计：Run/Debug 的语言构建与产物新鲜度

## 1. 统一前置，不统一编译器

父任务的保存服务是所有入口的第一道门；本子任务只定义保存成功后的语言/配置阶段：

```text
saveDirtyFiles
  → language plan / native build / artifact gate
  → existing Task Console or DAP launch
```

不新增 `BuildService<Language>` 这种跨语言抽象。语言集合和构建系统语义已在各语言模块，过度统一会违反语言差异下沉与开闭原则。

## 2. 入口矩阵

| 入口 | preflight 后动作 | 新鲜度来源 | 失败出口 |
| --- | --- | --- | --- |
| TS/JS test Run | `planTestRun` → `runTask` | Vitest 读取最新磁盘源码 | Task/notification |
| Rust test/main Run | `plan*` → `runTask` | cargo 增量编译/执行 | Task 输出，未创建即不可启动 |
| Go test/main Run | `plan*` → `runTask` | go toolchain 增量编译/执行 | Task 输出 |
| Java test/main Run | `ensureJavaArtifacts` → `plan*` → `runTask` | Java artifact gate + Maven/Gradle策略 | notification + 编译原文 |
| Rust/Go native Debug | `runNativeDebug` | 无头 cargo/go build + unique artifact | DebugPanel console，零 DAP session |
| Java Debug | `ensureJavaArtifacts` → JDTLS/host attach | artifact gate | DebugPanel console，零调试会话 |
| DAP config/entry | 保存前置 → `debugStore.start*` | 用户 `preLaunchTask` 后端执行 | DAP console/error |

## 3. 接线原则

### 3.1 gutter runner

`runTarget` / `debugTarget` 作为编辑器 gutter 的统一前门，先 await 注入的 save/preflight。成功后再调用现有 `runTestCase`、`runMain` 或语言 `planDebug`。`runNativeDebug` 内部不重复保存，避免语言调用链绕过/重复。

为了让 `runTarget` 保持命令式入口且不引入 editor 深导，生产 `useRunActions` 注入 `beforeStart`；如果 `RunTarget` 由其它非 React 调用方直接调用，则使用 app-level preflight registry/依赖参数，测试必须显式 fake，不允许静默回退到“未保存也运行”。

### 3.2 TitleBar DAP

`DebugRunButton` 挂载在 App Provider 子树中但不使用 FileActionsContext。保存服务需通过 app 组合层或 runner 的公开 preflight provider 注入 `debugStore` 的启动动作。公共 chokepoint 应覆盖：

- `start`（选中 launch config / 自动发现）；
- `debugEntry`（entry → config）；
- `startWithConfig`（gutter synthetic config、Java attach、rerun）。

避免在 `debugEntry` 和 `start` 各写一份保存调用，且 rerun 应重新检查当前 dirty 状态（但 clean tab 不写盘）。Java JDTLS 独立链也必须在其 dispatch 前经过同一门；否则 `startJavaDebug` 会绕过 `startWithConfig`。

### 3.3 DAP `preLaunchTask`

后端 `session::start` 继续是 `preLaunchTask` 的唯一执行者。前端只在启动前保存，并将 config 原样交给后端；不得把字符串再次交给 `runTask`。后端非零退出保持错误短路和 console 证据。

## 4. 旧产物保护

- 对 Rust/Go Debug，现有 native build 已是产物闸门，保存必须发生在 `hooks.build` 之前。
- 对 Java，使用 `ensureJavaArtifacts` 的唯一入口；不得把 Java 的 `target` 判定复制到通用 runner。
- 对 Rust/Go/TS Run，运行命令自身负责增量编译/解释执行；如果命令失败，Task Console 保存编译原文。不能在命令前无条件再执行 `cargo build`/`go build`，否则会重复编译并改变测试命令语义。
- 对用户自定义 DAP 配置，只有显式 `preLaunchTask` 才是构建保证；无配置时不猜测构建命令。该配置无可靠 artifact 判据时，仍不应宣称额外“已编译”。

## 5. 错误与 UI

- Run：语言 plan 返回 null 或 Task 启动失败，沿现有通知/结果失效路径；构建 stdout/stderr 由 Task Console 保留。
- Native Debug：沿 `failDebugSession`，保证 DebugPanel Console 有摘要和输出，且不创建 DAP session。
- Java：沿 `failDebugSession` / `notifyBlocked`，复用 Java gate 文案。
- DAP：沿 debug store/backend 既有 `sessionFailurePatch` 与 console；前置任务失败时不填充假的 session。

## 6. 并发与时序

- 保存 helper 的 workspace promise 协调由兄弟任务负责；构建只能在其 resolve 后开始。
- Debug 已有 `isLaunching`；native Debug 如需防止相同目标重复 build，增加最小的启动互斥而不是新增状态镜像。
- TaskStore 已对相同 project/config 的 running task 聚焦现有会话；保留此语义，不能在 preflight 前创建占位进程来实现去重。

## 7. 兼容与回滚

先接保存门，再补缺口构建接线。若某语言的自动 build 语义无法可靠实现，保持该语言原有命令并登记缺口，不在通用层硬编码；绝不能因“未实现构建”而放行已知过期的显式产物。所有接线可通过 runner launch seam 回退，不需要 IPC/数据库迁移。
