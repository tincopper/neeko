# 下线 Java 自写调试 host（A 路径）

## Goal

Java 调试只保留 **JDTLS 内 java-debug（B'）** 一条路径，删除自写 JVM DAP host（A）及其
工具链、配置项、回退 UI 与门禁。B' 的能力与行为保持不变。

## 现状（2026-12-03 调研）

- `dap.javaBackend: auto | jdtls | host`，`auto` 优先 B'，不可用时前端**询问/引导**用户切到 host。
- A 路径：`tools/java-host/`（318 行 Java）+ `dap/adapter/java/{protocol,debuggee}.rs`
  + `debug_java_attach` 命令 + 前端 `startJavaAttach` 与 host 回退 store。
- A 的能力受限（无 evaluate / 补全）；B' 已真机验证断点、栈、变量、evaluate 全链路。
- `tools/java-host/` 由 `test_host`（push 档）与 `build_host`（CI `java-host-check`）覆盖。

## Requirements

### R1 删除 A 的运行时路径
- 删除 `debug_java_attach` 命令与 `DebugRequest::JavaAttach`。
- 删除 `dap/adapter/java/debuggee.rs`（attach-first 的 JVM spawn / jdwp 端口解析）。
- 删除 `JavaAdapter` 的 host spawn、attach 载荷分支与 host jar 路径解析。
- `JavaBackend::plan` 只处理 `JavaJdtls`。

### R2 删除配置项与设置 UI
- 删除 `JavaDebugBackend` 枚举（Rust + 前端）、`DapConfig.javaBackend` 字段、
  `javaDebugBackend.ts` 解析器与 `DebugPanel` 的后端选择器。
- 老 `config.json` 中的 `dap.javaBackend` 键：**不迁移、不清理**（config 是多域共享文件，
  未建模键按现有透传规则保留，无消费者）。

### R3 删除前端回退链路
- 删除 `startJavaAttach`、`hostFallbackProjects`、`backendLabelBySession` /
  `pendingBackendLabelByProject` 及 `DebugSessionBadge` / `DebugVariablesPane` /
  `DebugPanel` 的后端标签与「切到 host」文案。
- `debug.ts` 的 Java 调试入口只走 B'；删除 `buildJavaDebugCommand` /
  `buildMainJavaDebugCommand` / `buildJavaClasspathEntries`（仅 A 使用）。
- jdtls 不可用时的提示改为：等待/安装 Java 语言服务器后重试，不再提供切换后端入口。

### R4 删除工具与门禁
- 删除 `tools/java-host/`。
- 删除 `test_host` / `build_host` 两条 gate 声明、CI `java-host-check` job、
  `BRANCH_PROTECTION.md` 的 required check、`package.json` 的 `test:host` / `build:host`，
  并更新 `lefthook.yml` 注释。
- 删除后本地 `pnpm check`、push 档、CI 均不得再引用它们（`check_gate_topology` 校验）。

### R5 行为保持
- B' 的探测、launch 载荷（args / mainClass / classPaths / modulePaths / projectName）、
  断点源路径翻译（`source_path.rs`）与 evaluate 能力完全不变。
- Run（非调试）路径不变。

## 非目标

- 不改进 jdtls 安装/探测；不新增自动重试。
- 不清理用户机器上已生成的 `~/.neeko/java-host/`（孤立文件，无害）。
- 不顺带重构 DAP 通用层。

## Acceptance Criteria

- [ ] 全仓（源码、测试、脚本、CI、文档）无 `debug_java_attach`、`JavaDebugTarget`、
      `JavaDebugBackend`、`java-host`、`test:host`、`build:host` 的活引用。
- [ ] `cargo test` 通过；`pnpm check:quick` 通过；`check_gate_topology` 0 违规。
- [ ] 设置 → Debug 页不再出现「Java 调试后端」选择器。
- [ ] jdtls 可用时：Java 测试/应用调试全链路（断点、栈、变量、evaluate）行为不变；
      jdtls 不可用时：报错提示等待/安装，不再出现「切到 host」入口。
- [ ] push 档不再运行 `test_host`；CI 不再有 `java-host-check` job。
- [ ] `BRANCH_PROTECTION.md` 与 required checks 一致（不再要求已删除的 job）。
