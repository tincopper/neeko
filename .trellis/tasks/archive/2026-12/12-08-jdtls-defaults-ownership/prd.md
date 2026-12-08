# jdtls 默认值所有权：references 反编译路径关闭 + 同源护栏

## 背景（实测取证，2026-12-08）

用户仓库 `~/workspaces/java_space/hodor` 的 Neeko 控制台出现 jdtls error 刷屏。分三条，只有
第二条属于 Neeko 的责任：

1. `Cannot nest '…/target/generated-sources/annotations' inside '…/target/generated-sources'`
   （Java Model code 964）—— m2e-apt 与用户 pom 的目录约定冲突，**上游 + 用户工程侧问题**，
   本次不处理（另案：日志分层与副作用可见性）。
2. `NullPointerException: … "this.fRoot" is null` —— **Find References 整单失败**，本次目标。
3. `Unable to simplify switch on enum` —— 反编译引擎噪音，无需处理。

### 根因（字节码取证）

`JDTUtils.searchDecompiledSources` 的前置门控是两条 **AND**：

```java
if (!PreferenceManager.isClientSupportsClassFileContent()) return emptyList();
if (!Preferences.isIncludeDecompiledSources())            return emptyList();
// 之后：ContentProviderManager.getSource → ASTParser → OccurrencesFinder
```

| 门控 | 值 | 来源 |
| --- | --- | --- |
| `isClientSupportsClassFileContent()` | `true` | **我们的** `extendedClientCapabilities.classFileContentsSupport`（`plugin/builtins/java.rs`，为 jdt:// 跳转必须保留） |
| `isIncludeDecompiledSources()` | `true` | jdtls `Preferences` 构造器硬编码；**我们从未设置**（全仓 grep 零命中） |

进入后必炸：`JDTUtils` 把 `OccurrencesFinder.initialize(...)` 的**返回错误消息 pop 掉**，
失败时不设 `fRoot`，紧接着 `getOccurrences()` → `performSearch()` → `fRoot.accept(...)` → NPE。
`ReferencesHandler$1.acceptSearchMatch` 抛出后整个 `textDocument/references` 变成 JSON-RPC
error response，前端 `useLspDefinition.ts` 的 catch 弹 “Find References Failed”。

即：**能力声明（我们的决定）解锁了一条路径，而该路径的开关（别人的默认）我们没管。**
VSCode 侧默认值同样是 `true`（上游 bug 两边都踩），但 VSCode 有设置 UI 可关，Neeko 没有任何
逃生门——且我们声明 `didChangeConfiguration.dynamicRegistration: false` 后从不发送该通知，
改设置等于重启会话（Java 重启 = 数十秒重新导入）。

## 目标

把「能力声明所解锁的服务器路径」的开关**收回到 Neeko 显式声明**，消除 Find References 的
整单失败，并让「能力声明 ↔ 受门控设置」的同源关系**由机器校验**，避免同类缺陷再次静默出现。

## 需求

### R1 显式声明（修当下）

`java_initialization_options_for` 的 `settings.java` 下新增：

```json
"references": { "includeDecompiledSources": false }
```

- 必须与 `classFileContentsSupport: true` 的声明处在同一文件、并互相注释引用（解释二者是
  AND 门控的两半）。
- 不得改为「按语言分支」——差异是插件数据（红线 15），落点只能是 `plugin/builtins/java.rs`。

### R2 同源护栏（防复发）

新增/扩展护栏测试，机械校验以下**判据**：

> 若 `extended_client_capabilities.classFileContentsSupport == true`，
> 则 `initializationOptions.settings.java.references.includeDecompiledSources`
> 必须**存在且为 `false`**。

反向同样成立：若该键被设为 `true`（或删除），测试必须红并给出「为什么不能」的文案
（引用 `OccurrencesFinder.fRoot` 为空的上游缺陷与堆栈落点）。

### R3 证据留痕（可追溯）

在 `.trellis/spec/backend/lsp-domain.md`「能力声明必须与实现一致」小节补充本次实测结论
（门控是 AND、`initialize()` 返回值被丢弃、默认值属于客户端责任），使后续会话无需重新
反编译取证。

## 非目标（明确不做）

- 不改用户 Java 工程任何文件（pom / .classpath / .factorypath / .settings）。
- 不处理 code 964（`Cannot nest …`）—— 那是上游 + 用户 pom 约定，另案。
- 不做日志来源域分层（`lifecycle` / `protocol` / `server-internal`）、不做元数据写回快照、
  不做三层设置模型与 `workspace/configuration` 真实现。这些是后续独立任务。
- 不动 `extended_client_capabilities.classFileContentsSupport`（jdt:// 跳转依赖它）。

## 验收标准

- [ ] AC1：`java_initialization_options_for` 返回载荷含
      `settings.java.references.includeDecompiledSources == false`（单测直接断言）。
- [ ] AC2：护栏测试在「能力为 true 但该键缺失」时失败；在「该键为 true」时失败；
      在当前实现下通过。
- [ ] AC3：既有 java 插件测试全绿（`java_plugin_advertises_only_implemented_extended_capabilities`
      / `java_options_carry_import_settings_and_interactive_build` /
      `java_options_inject_bundles_only_when_ready` 等），`cargo test` 该模块无回归。
- [ ] AC4：`pnpm check:quick` 通过（收尾只跑一次）。
- [ ] AC5：spec 补充记录（R3）已落盘。

## 约束

- 红线 14：声明与消费同 diff。本次不新增能力声明，只补受门控设置。
- 红线 15：语言差异落插件数据，禁止 `language_id == "java"` 分支。
- TDD：先写 AC1/AC2 的失败测试（Red），再改实现（Green）。
- 该设置只在**会话创建时**生效（我们不发送 `didChangeConfiguration`）——验证需重启 LSP 会话。

## 已知代价（需在 spec 记录）

对 JDK / 三方 jar 符号 Find References 时，不再列出「反编译源码内部的自引用」（那些结果
本就是 `jdt://` 虚拟文档）。带 `-sources.jar` 的依赖仍走真实源码（`java-src-cache` 机制），
不受影响。
