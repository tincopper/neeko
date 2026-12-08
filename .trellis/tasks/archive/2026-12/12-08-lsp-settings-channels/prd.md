# 三层设置模型 + workspace/configuration 真实现

## 背景

两条结构性缺口，都在同一处收口：

1. **`workspace/configuration` 是桩**：`build_client_capabilities()` 声明
   `workspace.configuration: true`，而 `lsp/server_request.rs` 对**每一个**
   `ConfigurationItem` 都回 `{}`。这是红线 14 的「声明了却没实现」。今天后果温和（jdtls 只用
   它拉 `java.format.tabSize` / `java.format.insertSpaces`），但它意味着我们没有设置通道。
2. **`didChangeConfiguration` 从不发送**：我们声明
   `didChangeConfiguration.dynamicRegistration: false`，然后全仓零发送。jdtls 其实**实现了**
   `didChangeConfiguration`（`JDTLanguageServer` → `Preferences.updateFrom(settings)`），
   即设置本可热更新。

后果（`12-08-jdtls-defaults-ownership` 里已记录）：改任何 Java 相关设置都必须重启会话，
而 Java 重启 = 数十秒重新导入。也正因如此，上一个任务只能选择「默认关掉」而不是
「把开关留给用户」——**没有设置通道时，用户没有逃生门**。

## 目标

建立三层设置模型并真实现两条通道，使 LSP 设置**无需重启会话**即可生效，且能力声明与实现一致。

## 需求

### R1 三层模型

优先级从低到高：

| 层 | 来源 | 可变性 |
| --- | --- | --- |
| 插件默认 | 代码（`LspPlugin` 字段 / 插件内置载荷） | 随版本 |
| 项目覆盖 | 持久化配置，按 **项目 × 语言** 定址 | 用户可改，重启后保留 |
| 会话运行时覆盖 | 内存，供自动降级 / 临时调整 | 随会话 |

- 取值必须是**纯函数**（三层输入 → 生效值），可脱离 Tauri 运行时单测。
- 合并语义须明确：是深合并还是按 section 整体替换，必须写进契约并由测试钉住。
- 不得引入第四层（如「环境变量覆盖」）——YAGNI。

### R2 `workspace/configuration` 真实现

- 按 `items[].section` 从 R1 的生效值取；`scopeUri` 存在时按该项目解析。
- 取不到该 section → 回**该 section 的插件默认值**（而不是空对象），除非确实没有默认值，
  此时回 `null`（LSP 允许）而非 `{}`——空对象会被服务器当成「用户显式设为空」。
- 必须有测试覆盖：已知 section / 未知 section / 带 scopeUri / 不带 scopeUri。

### R3 `didChangeConfiguration` 推送

- 设置变更时向**受影响**的活跃会话发送该通知（不是向所有会话广播）。
- 受影响判定须由数据驱动（哪条设置影响哪个语言），禁止 `language_id == "xxx"` 分支（红线 15）。
- 发送失败不得静默：须进入会话诊断（与 stderr 同一证据宿主）。

### R4 设置 UI 落点

- 在既有 LSP 设置面板（`src/features/settings/components/LspPanel.tsx`）扩展，不新建并行面板。
- 至少暴露上一个任务引入的「反编译引用」开关（`java.references.includeDecompiledSources`），
  使默认值之外用户仍有选择权。
- 保存后必须触发 R3，**不需要**重启会话；UI 须明确提示「已热更新」或「需重启」（按服务器
  实际能力）。

### R5 能力声明与实现一致

- `workspace.configuration: true` 保留的唯一前提是 R2 真实现。
- 若最终不做 R2，必须**删掉该声明**（红线 14 的两条出路，桩不在其中）。

## 非目标

- 不做设置项的 schema 生成器 / 自动发现（手写必要项即可）。
- 不做跨项目批量设置编辑。
- 不改 `LspSettings` 既有字段语义（`autoStart` / `deactivateStopMinutes` / `customServers` /
  `importStrategy` 保持兼容）。
- 不为「所有可能的服务器设置」开洞：只开放有明确消费点与护栏的项。

## 验收标准

- [ ] AC1：三层合并是纯函数，覆盖优先级由单测逐层钉住（含「项目层缺该键 → 回落插件默认」）。
- [ ] AC2：`workspace/configuration` 对已知 section 返回生效值、未知 section 返回 null
      而非 `{}`（单测，桩 transport 即可）。
- [ ] AC3：设置变更后活跃会话收到 `didChangeConfiguration`，且**未受影响**的会话不收到
      （单测断言收件人集合）。
- [ ] AC4：UI 改动某个 Java 设置后，不重启会话即生效（手工验证 + 至少一条自动化测试覆盖
      「保存 → 发送通知」链路）。
- [ ] AC5：`pnpm check:quick` 通过。
- [ ] AC6：spec 记录三层模型契约、`null` vs `{}` 的区别、以及「受影响会话」的数据驱动判定。

## 约束

- 红线 6：命令层保持极薄（设置读写只做参数校验 + 调度）。
- 红线 14：能力声明与实现同 diff；本任务**必须**消除 `configuration: true` 的桩状态。
- 红线 15：语言差异落插件数据。
- 红线 4：设置载荷通常很小，但若一次返回全量设置须确认 IPC 预算。
- 该任务工作量最大，建议先落 R1 + R2（后端契约与通道），再做 R3 + R4（推送与 UI）。

## 依赖

- 逻辑上独立于三个兄弟任务，但若 `lsp-log-source-domains` 先落地，R3 的发送失败证据可直接
  复用来源域字段（不构成阻塞）。
