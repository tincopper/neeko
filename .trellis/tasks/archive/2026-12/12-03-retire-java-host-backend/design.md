# 设计：下线 Java 自写调试 host

## 1. 目标形态

删除前：

```
编辑器 Debug ──► javaDebugStore ──┬─ debugJavaStart (B') ──► jdtls java-debug (DAP over TCP)
                                  └─ startJavaAttach (A) ──► spawn JVM(jdwp) + java -jar neeko-java-host.jar
                                          ▲
                        dap.javaBackend = auto|jdtls|host（auto 不可用时询问）
```

删除后：

```
编辑器 Debug ──► javaDebugStore ──► debugJavaStart ──► jdtls java-debug (DAP over TCP)
                                        └─ 不可用 → 提示等待/安装语言服务器（无切换入口）
```

## 2. 关键决策

| 决策 | 取值 | 理由 |
| --- | --- | --- |
| `JavaDebugBackend` 枚举 | **整体删除**（不留单值 `Jdtls`） | 只剩一种后端，保留枚举只会产生无意义分支与「配置了但不生效」的错觉 |
| 老配置 `dap.javaBackend` | 不迁移、不清理 | `config.json` 多域共享、`save_config` 整份覆盖；为删一个键引入读改写盘不值得。未建模键按现有规则透传 |
| `JavaAdapter` | **保留**，只删 spawn/attach 分支 | B' 仍需 `plugin()` 的 `build_launch_args` / `launch_request_command`；B' 走 `SessionRoutePlan::Connect`，不经过 `resolve_spawn` |
| `resolve_spawn` / `is_available` | 保留最小实现（`Err` / `false`）+ 注释说明死路径 | trait 必需方法；B' 不消费。`false` 同时保证任何误入 Spawn 路径的调用立即失败 |
| 前端 backend label / host fallback | 全删 | 单后端下 label 恒为 jdtls，显示它没有信息量 |
| `buildJavaDebugCommand` / classpath 构造 | 删除 | 仅 A 的 attach 载荷需要；B' 的 classpath 由 Rust 侧 `plan_jdtls` 补齐 |
| `tools/java-host/` | 删除 | A 的产物来源 |
| 门禁 | 删 `test_host` / `build_host` 与 CI job | 脚本随工具一起删；`check_gate_topology` 强制声明与接线一致 |

## 3. 影响面清单

### Rust（src-tauri）
| 文件 | 动作 |
| --- | --- |
| `src/dap/types.rs` | 删 `JavaDebugBackend` + 测试；删 `JavaDebugTarget`；删 `DebugRequest::JavaAttach`；`LaunchConfig.port` 删除；`classpath`/`project_name` 注释去掉 A 描述 |
| `src/dap/adapter/java/debuggee.rs` | **整文件删除** |
| `src/dap/adapter/java/protocol.rs` | 删 `host_jar_path*` / `JAVA_HOST_*` 常量、host spawn、attach 的 `build_launch_args` 分支与对应测试；`launch_request_command` 恒 `launch`；保留 launch 载荷与 `kind/matches_type/adapter_id/handshake_order` |
| `src/dap/adapter/java/backend.rs` | 删 `plan_attach`、`load_java_backend`、`allows_jdtls` 分支、A 相关测试；`plan` 只 match `JavaJdtls` |
| `src/dap/commands.rs` | 删 `debug_java_attach` |
| `src/lib.rs` | 删命令注册 |
| `src/dap/launch.rs` | 删/改 attach 注释 |
| `src/dap/project_context.rs` | 测试里的 `"junit": "/p/java-host"` 改为中性路径（该测试只验证 type 别名归一） |

### 前端（src）
| 文件 | 动作 |
| --- | --- |
| `shared/types/settings.ts` | 删 `DapConfig.javaBackend` 与 `JavaDebugBackend` 类型 |
| `shared/utils/javaDebugBackend.ts` + 测试 | **删除** |
| `features/settings/api/settingsApi.ts` | 删 `readJavaDebugBackend` 与相关导入 |
| `features/settings/components/DebugPanel.tsx` | 删后端选择器（保留该面板的其它内容；若面板只剩它则整文件删除并断开引用） |
| `features/settings/components/SettingsPanel.tsx` / `SettingsView.tsx` | 删 `javaBackend` props 穿线 |
| `features/runner/api/debugApi.ts` | 删 `debugJavaAttach` 与 `JavaDebugAttachTarget` |
| `features/runner/store/javaDebugStore.ts` | 删 `startJavaAttach`、hostFallback、backendLabel 字段与动作；保留 `zeroTestReported` / `resetSession` |
| `features/runner/languages/java/debug.ts` | 只走 B'；删 A 的 attach 分支与 import |
| `features/runner/languages/java/commands.ts` | 删 `buildJavaDebugCommand` / `buildMainJavaDebugCommand` / `buildJavaClasspathEntries`（确认 `buildJavaRunCommand` 仍用 `buildJavaClasspath`） |
| `features/runner/components/DebugSessionBadge.tsx` | 删 `javaBackendLabel` prop 与 host 文案 |
| `features/runner/components/DebugPanel.tsx`、`DebugVariablesPane.tsx` | 删 backend label 与 evaluate 可用性判断（jdtls 下恒可用） |
| `features/runner/types.ts` | 删 `JavaBackendLabel` 等类型与注释 |
| 相关测试 | 删除/改写 host 分支用例 |

### 工具与门禁
- `tools/java-host/`（整个目录）
- `tools/guards/ledger/gates.json`：删 `test_host`、`build_host`
- `.github/workflows/ci.yml`：删 `java-host-check` job
- `.github/BRANCH_PROTECTION.md`：删 required check 与该段落
- `package.json`：删 `test:host`、`build:host`
- `lefthook.yml`：更新注释中的四条门禁列表

### 文档
- `.trellis/spec/backend/dap-domain.md`：Java 后端章节改为「仅 JDTLS」，
  记录 A 下线日期与原因（B' 真机验证通过）。
- `docs/` 中 java debug / java-host 相关说明（grep 确认后更新）。

## 4. 风险与缓解

| 风险 | 缓解 |
| --- | --- |
| 误删 B' 共用的 launch 载荷代码 | 先跑 `cargo test dap::adapter::java` 红绿验证；只删 `request == "attach"` 分支 |
| `is_available=false` 影响 B' | B' 走 `SessionRoutePlan::Connect`，不调用 `plugin.is_available`；实施后跑 Java 调试单测与真机手测 |
| 前端漏删导致死代码/类型错误 | `pnpm check:quick` + `tsc` 全量；删除后全仓 grep 关键符号应为 0 |
| 门禁只改一处（声明/CI/branch protection） | `check_gate_topology` 机器校验；实施后单独跑该护栏 |
| 老配置里 `javaBackend: "host"` 的用户 | 行为等价于「只用 jdtls」：host 键被忽略，jdtls 不可用时提示安装。Release notes 说明 |

## 5. 回滚

单次提交（或按后端/前端/门禁三段提交）可整体 `git revert`；用户机器上的
`~/.neeko/java-host/` 与 `dap.javaBackend` 键无需清理（孤立数据）。
