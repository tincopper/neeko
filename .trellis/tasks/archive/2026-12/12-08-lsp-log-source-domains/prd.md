# LSP 日志来源域分层（server-internal 默认折叠）

## 背景

2026-12-08 用户 Java 项目控制台被 jdtls error 刷屏，其中**只有一条**属于 Neeko 的责任
（Find References 的 NPE，已在 `12-08-jdtls-defaults-ownership` 修复）。其余是 jdtls
内部诊断：

- `Cannot nest '…/generated-sources/annotations' inside '…/generated-sources'`
  （m2e-apt 与用户 pom 的目录约定冲突，每次 import 刷两遍，`.metadata/.log` 里累计 20 次）；
- `Unable to simplify switch on enum: const(1) not found`（反编译引擎噪音）。

它们与「服务器起不来」在面板里长得一模一样（都是红色 `error`），因为
`lsp/session/notify.rs` 把 `window/logMessage` 的 `MessageType.Error` 直接映射成
`level: "error"`。**服务器的自评严重度 ≠ 对用户的严重度。**

## 目标

让日志面板按**来源域**区分证据，使服务器内部诊断不再抢占顶层注意力，同时**不丢失任何
证据**（折叠 ≠ 隐藏）。

## 需求

### R1 来源域是数据字段

`LspServerLogEntry` 新增来源域字段，取值至少覆盖：

| 域 | 含义 | 典型来源 |
| --- | --- | --- |
| `lifecycle` | 启动 / 握手 / 退出 / 重启预算 / 安装 | instance 探针、manager 装配失败 |
| `protocol` | JSON-RPC 层 | error response、`$/progress` 异常 |
| `server-internal` | 服务器自身内部诊断 | Eclipse/m2e 异常、反编译引擎噪音、`window/logMessage` |

- 字段必须**向后兼容**：旧载荷缺该字段时反序列化不失败（`#[serde(default)]`），
  缺省值语义须明确定义（建议缺省 `protocol`，因为既有写入点大多是协议层）。
- 字段进入 IPC 契约 → 前端类型同步（`src/features/lsp/types.ts`）。

### R2 判定发生在**写入点**，不是渲染点

域由**写入方**声明（它知道这行来自 stderr 泵 / `window/logMessage` / 探针 / 装配失败），
禁止在渲染侧用消息文本正则反推来源。理由：文本匹配是无界输入上的猜测，且同一文本可能
来自不同域。

### R3 面板分层展示

日志控制台默认只展开 `lifecycle` + `protocol`，`server-internal` 归入可展开的折叠段，
**并显示其条数**（「另有 N 条服务器内部日志」）。展开后按原顺序与原文展示。

### R4 不改变 level 语义

`level` 仍表达服务器自评严重度，域是正交维度。禁止用「降级 level」实现折叠——
那会让证据在按 level 过滤时消失。

## 非目标

- 不改 `LogRingBuffer` 的字节预算与截断策略（红线 4 的既有口径不动）。
- 不做「已知模式解释」（那是兄弟任务 `lsp-known-noise-explanations`）。
- 不改 stderr 的 `log::warn!` 落盘行为。

## 验收标准

- [ ] AC1：`LspServerLogEntry` 含域字段；缺该字段的旧 JSON 反序列化成功且域取缺省值（单测）。
- [ ] AC2：`window/logMessage` 的条目域为 `server-internal`；instance 探针 / 装配失败为
      `lifecycle`；stderr 泵的域有明确归属且由测试钉住。
- [ ] AC3：前端渲染层按域折叠，`server-internal` 条数可见；折叠不改变条目总数与顺序
      （纯函数单测 + 组件交互测试）。
- [ ] AC4：`pnpm check:quick` 通过。
- [ ] AC5：spec（`lsp-domain.md`）记录「域由写入方声明」的判据与反例。

## 约束

- 红线 15：域判定不得按 `language_id` 分支。
- 红线 4：新增字段会增大单条 JSON，须确认 `LOG_ENTRY_JSON_MAX_BYTES` 与
  `LSP_SERVER_LOGS_MAX_BYTES` 的编译期断言仍成立（必要时按真实序列化重新计量）。
- 红线 5 不适用（不是事件名）。
