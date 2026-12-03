# 实施：下线 Java 自写调试 host

TDD 与验证口径：删除类改动先跑**删除前**的基线测试（`cargo test dap`、`vitest runner`），
再删代码，最后用同一批测试 + 全仓 grep 证明无残留。门禁只在收尾跑一次 `pnpm check:quick`。

> **进度（2026-12-03）**：代码、工具、门禁、文档全部完成。
> 验证：`cargo test` 3751 passed / 15 ignored；`pnpm check:quick` 44/44 通过；
> `check_gate_topology` 9 gate / 6 CI job / 3 hook / 0 漂移；护栏自测 862 全绿。
> 仅剩真机手测（需 JDK + jdtls）待人工执行。

## 0. 前置阅读

- [x] `src-tauri/AGENTS.md`、`src/AGENTS.md`
- [x] `.trellis/spec/backend/dap-domain.md` 的 Java 后端章节
- [x] `.trellis/spec/frontend/state-management.md`（javaDebugStore 的删除边界）

## 1. 基线

- [x] `cargo test dap::adapter::java`（删除前全绿，记录用例数）
- [x] `npx vitest run src/features/runner`（删除前全绿，记录用例数）

## 2. 后端删除

- [x] `src/dap/types.rs`：删 `JavaDebugBackend`（含测试）、`JavaDebugTarget`、
      `DebugRequest::JavaAttach`、`LaunchConfig.port`；更新 `classpath` / `project_name` 注释。
- [x] `src/dap/adapter/java/debuggee.rs`：整文件删除；`mod.rs` 去掉声明。
- [x] `src/dap/adapter/java/protocol.rs`：删 `host_jar_path*`、`JAVA_HOST_*`、
      host spawn、`request == "attach"` 的 `build_launch_args` 分支及相关测试；
      `launch_request_command` 恒 `launch`；保留 B' launch 载荷测试。
- [x] `src/dap/adapter/java/backend.rs`：删 `plan_attach`、`load_java_backend`、
      `allows_jdtls` 分支、A 相关测试；`plan` 只 match `JavaJdtls`。
- [x] `src/dap/commands.rs`：删 `debug_java_attach`；`src/lib.rs` 删注册。
- [x] `src/dap/launch.rs`：删除/改写 attach 注释。
- [x] `src/dap/project_context.rs`：测试夹具路径 `"/p/java-host"` 改为中性路径。
- [x] 验证：`cargo test dap` 全绿；`rg "JavaDebugTarget|debug_java_attach|java_host|JavaDebugBackend" src-tauri/src` 为 0。

## 3. 前端删除

- [x] `shared/types/settings.ts`：删 `DapConfig.javaBackend`、`JavaDebugBackend`。
- [x] 删除 `shared/utils/javaDebugBackend.ts` 与其测试。
- [x] `features/settings/api/settingsApi.ts`：删 `readJavaDebugBackend`。
- [x] `features/settings/components/DebugPanel.tsx`：删后端选择器；若面板无其它内容，
      整文件删除并断开 `SettingsPanel` / `SettingsView` 的引用与 props。
- [x] `features/runner/api/debugApi.ts`：删 `debugJavaAttach` 与 attach target 类型。
- [x] `features/runner/store/javaDebugStore.ts`：删 `startJavaAttach`、hostFallback、
      backend label 字段/动作；保留 `zeroTestReported` 与 `resetSession`。
- [x] `features/runner/languages/java/debug.ts`：只走 B'；删 attach 分支。
- [x] `features/runner/languages/java/commands.ts`：删 `buildJavaDebugCommand` /
      `buildMainJavaDebugCommand` / `buildJavaClasspathEntries`；确认 Run 路径仍通过。
- [x] `features/runner/components/DebugSessionBadge.tsx` / `DebugPanel.tsx` /
      `DebugVariablesPane.tsx`：删 backend label 与 host 文案；evaluate 恒可用。
- [x] `features/runner/types.ts`：删 `JavaBackendLabel` 等类型。
- [x] 更新/删除相关测试（`debugStore.test.ts`、`useRunActions.test.ts` 等）。
- [x] 验证：`rg "startJavaAttach|javaBackend|JavaBackendLabel|debugJavaAttach" src` 为 0；
      `npx tsc --noEmit` 通过。

## 4. 工具与门禁

- [x] 删除 `tools/java-host/`。
- [x] `tools/guards/ledger/gates.json`：删 `test_host`、`build_host`。
- [x] `.github/workflows/ci.yml`：删 `java-host-check` job。
- [x] `.github/BRANCH_PROTECTION.md`：删 required check 与相关段落。
- [x] `package.json`：删 `test:host`、`build:host`。
- [x] `lefthook.yml`：更新注释中的门禁列表（去掉 `test_host`）。
- [x] 护栏自测同步：`core/quick.py` 删 `JAVA_HOST_DIR` / `_is_java_host` 与缺口声明；
      `test_gates.py` / `test_quick.py` 删对应期望；`CONTRIBUTING(.md/_CN.md)` 命令表同步。
- [x] 验证：`python3 tools/guards/run.py run --only check_gate_topology --no-selftest` 0 违规；
      `rg "java-host|test:host|build:host|test_host|build_host" .github tools/guards/ledger lefthook.yml package.json` 为 0（历史注释除外）。

## 5. 文档

- [x] `.trellis/spec/backend/dap-domain.md`：Java 后端改为「仅 JDTLS」，记录 A 下线（2026-12-03）
      与「不再有后端选择」的契约。
- [x] `docs/` 中 `java-host` / Java 后端选择的描述（grep 后更新）。
- [x] Release notes 提示：`dap.javaBackend` 配置键不再生效。

## 6. 收尾验证

- [x] `cargo test`（全量）：3751 passed / 15 ignored。
- [x] `pnpm check:quick`：44/44 通过。
- [ ] 真机手测（需要 JDK + jdtls）：Java 测试与应用调试各一次，断点/栈/变量/evaluate 正常；
      停掉 jdtls 后提示等待/安装，不再出现切换入口。
- [x] `add_session.py` 记录；**不主动提交**（由用户决定提交时机）。
