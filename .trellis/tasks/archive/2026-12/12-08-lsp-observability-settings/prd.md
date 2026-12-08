# jdtls 故障后续四项：日志分层 / 已知模式解释 / 元数据写回可见性 / 设置通道

## 来源需求

2026-12-08 用户 Java 项目（`~/workspaces/java_space/hodor`）的 jdtls error 刷屏事件。经取证
拆成三个独立问题，其中 P2（Find References 的 NPE）已在 `12-08-jdtls-defaults-ownership`
修复。本父任务承载**剩余四项**结构性改进。

| 原编号 | 问题 | 归属 | 子任务 |
| --- | --- | --- | --- |
| P1 | `Cannot nest …`（code 964）在面板里冒充用户错误 | 上游 + 用户 pom；Neeko 侧做可见性与解释 | 02、03 |
| P1' | 服务器写回项目元数据（42 个 `.factorypath`）零提示 | 纯 Neeko 侧 | 04 |
| P3 | 反编译引擎噪音混在 error 里 | 纯 Neeko 侧 | 01、02 |
| 边界 B | `workspace/configuration` 是桩、`didChangeConfiguration` 从不发送 | 纯 Neeko 侧（红线 14） | 05 |

## 子任务映射

| 目录 | 交付物 | 独立性 |
| --- | --- | --- |
| `12-08-lsp-log-source-domains` | 日志来源域分层（`server-internal` 默认折叠） | 可独立实现与验收 |
| `12-08-lsp-known-noise-explanations` | 已知上游噪音的解释层（code 964 为首条） | 与 01 正交（按内容 vs 按来源） |
| `12-08-lsp-project-metadata-writes` | 服务器写回元数据的可见性（只观测不改写） | 独立 |
| `12-08-lsp-settings-channels` | 三层设置模型 + 两条通道真实现 | 工作量最大，内部建议分两步 |

**这不是依赖系统**：四个子任务都能独立实现与验收。仅在实现细节上有可复用之处（01 的来源域
字段可被 05 的发送失败证据复用），已在各子任务 `prd.md` 中注明，不构成阻塞。

## 跨子任务验收标准

- [ ] AC1：四个子任务各自的验收标准全部满足并归档。
- [ ] AC2：**未修改用户 Java 工程任何文件**（pom / `.classpath` / `.factorypath` /
      `.settings`）。全流程只读该仓库。
- [ ] AC3：`pnpm check:quick` 在最终状态下通过；`cargo test --lib lsp::` 无回归。
- [ ] AC4：`/Users/tomgs/workspaces/java_space/hodor` 的 `git status --short` 在实施前后
      **无新增条目**（既有 42 条 `.factorypath` 不计入本次改动——它们是历史遗留，由子任务 04
      负责**告知**用户而非清理）。
- [ ] AC5：spec（`lsp-domain.md`）在全部完成后记录四条判据：
      来源域由写入方声明、已知噪音目录是数据、只观测不改写、`null` vs `{}` 的区别。

## 全局约束

- 红线 3 / 4 / 6 / 13 / 14 / 15 / 16 / 17 见各子任务。
- 红线 15 是四条子任务的共同底线：**任何**按语言的差异都落插件数据，禁止 `language_id` 分支。
- TDD：每个子任务先写失败测试再实现。
- 不主动提交代码（按项目规范，收尾由用户决定）。

## 建议执行顺序

1. `12-08-lsp-log-source-domains`（01）—— 后续三条的展示基础，且改动面小。
2. `12-08-lsp-known-noise-explanations`（02）—— 与 01 正交，可并行。
3. `12-08-lsp-project-metadata-writes`（03）—— 独立。
4. `12-08-lsp-settings-channels`（04）—— 最大，最后做；先落后端契约与通道，再做 UI。

顺序建议**只影响效率，不影响可行性**：任一子任务都可单独开始。
