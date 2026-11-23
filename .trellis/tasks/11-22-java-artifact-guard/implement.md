# 实施计划：Java 产物可信性防线

> 依据 `prd.md`（R1-R6 / A1-A10）与 `design.md`（§1-§10）。顺序即提交顺序；每阶段以
> 可独立验证的产物收尾，验证不通过不进入下一阶段。

## 阶段 0 · 前置阅读（不改代码）

注入清单（`implement.jsonl`）已覆盖：`frontend/index.md`、`frontend/type-safety.md`、
`backend/dap-domain.md`、`guides/invariant-enforcement.md`、`guides/code-reuse-thinking-guide.md`、
`unit-test/frontend-testing.md`、`unit-test/mock-strategies.md`。

以下三份**超过注入上限（32KB）会被截断**，按需 grep 局部读，不要整篇读：
`frontend/quality-guidelines.md`、`frontend/api-layer.md`、`backend/quality-guidelines.md`。

- [ ] 上述注入清单全读
- [ ] `rg -n "file_command|FILE_COMMANDS" tools/guards/checks/check_file_io_scope.py`（新文件命令的护栏口径）
- [ ] `rg -n "import|白名单|architecture" src/features/runner/languages/__tests__/architecture.test.ts`（语言模块 import 白名单）
- [ ] `rg -n "read_file_size" src-tauri/src/common/file/reader_bytes.rs src-tauri/src/file/commands.rs`（新 stat 命令的仿写基线）

**门禁**：能说清三件事——新命令该落在哪个 API 文件、`LangIo` 增方法要改哪些 fake、哪条护栏会被触发。

---

## 阶段 1 · 后端 stat 通道

- [ ] `src-tauri/src/common/file/reader_bytes.rs`：新增 `read_file_metadata(scope, address) -> { size, mtime_ms }`
  - Local：`spawn_blocking` + `std::fs::metadata` → `mtime()` → `duration_since(UNIX_EPOCH)` 毫秒；
  - WSL/Remote：`stat -c '%s %Y' <path>`（与 `shell_file_size` 同一 shell 通道写法，秒 → ms）；
  - 失败映射 `AppError::File`（沿用同文件措辞）。
- [ ] `src-tauri/src/file/commands.rs`：新增 `#[tauri::command] read_file_stat(workspace, file_path, base)`
  → `resolve_file_target` + `read_file_metadata`（与 `read_file_size` 逐行同构）。
- [ ] 命令注册：`src-tauri/src/lib.rs`（或既有 invoke handler 列表）**同一 commit 内**注册，漏注册 = 前端恒 null。
- [ ] Rust 单测：`reader_bytes` 内测 mtime 解析与 `%s %Y` 解析纯函数化后的行为（沿用本 crate 的临时目录夹具惯例，禁止硬编码 POSIX 绝对路径）。

**验证**：`cargo test --manifest-path src-tauri/Cargo.toml file::` / `pnpm lint:rust`
**回滚点**：本阶段独立可回退（无调用方）。

---

## 阶段 2 · 前端 IO 原语

- [ ] `src/shared/api/fileBytes.ts`：新增 `readFileStat(workspace, filePath, options): Promise<{size:number; mtimeMs:number}>`
  （与 `readFileSize` 同族；注释说明「stat 通道 = 大小 + mtime」）。
- [ ] `src/features/runner/languages/contract.ts`：`LangIo` 增
  - `statFile(projectId, relPath, base): Promise<{ size: number; mtimeMs: number } | null>`；
  - `readBytes(projectId, relPath, base, maxBytes): Promise<Uint8Array | null>`；
  - 两者契约写明「**不抛**，失败一律 `null`」。
- [ ] `src/features/runner/languages/io.ts`：生产实现（`activeWorkspaceSession(projectId)` + `base` 拼绝对路径，
  与 `readText` 同一寻址写法；`readBytes` 用 `readFileBytes` + `length: maxBytes`，`ArrayBuffer → Uint8Array`）。
- [ ] 更新所有 fake `LangIo`（`languages/**/__tests__/*`、`runner/**/__tests__/*`）：默认返回 `null`（= 降级档），
  个别用例显式给值。

**验证**：`pnpm test:fe`（既有用例必须全绿——新增方法是可选语义，不该打红任何旧断言）

---

## 兄弟任务已交付的新事实（2026-11-23）

`11-22-debug-console-visibility` 已合入（`686b478c`）：Debug 失败统一出口
`failDebugSession({projectId, message, detail})` 已存在（`exec/debugConsole.ts`），
Java `debug.ts` 的 5 处阻断已改走它。本任务的闸门在 Debug 侧**直接复用** `failDebugSession`，
不再手写 `pushConsole + notifyDebugError`；Run 侧（planTestRun / planMainRun）仍走
`io.notify`（语言模块无 store 依赖，维持既有形态）。

## 阶段 3 · 判定与闸门（`languages/java/artifacts.ts` 新增）

- [ ] 常量 `ECJ_ERROR_STUB_MARKER = 'Unresolved compilation problem'`，注明来源与失效条件。
- [ ] `env.ts`：`javaCompiledClassExists` → 拆分出 `findJavaCompiledClass(moduleRoot, fqcn, probe): Promise<string | null>`
  （保留 `javaCompiledClassExists` 作为薄封装，供既有测试与其它调用点）。
- [ ] `inspectJavaArtifact({ projectId, moduleRoot, filePath, io })`：实现 `design.md §1.2` 的**三判据与顺序**
  （存在 → 桩 → 新鲜度 → `unknown`）。
- [ ] `ensureJavaArtifacts(args)`：实现 `design.md §2` 决策表 + settle（`wait` 注入，默认 250ms）
  + 编译后复判 + 文案（`§6` 模板）。
- [ ] 从 `debug.ts` 移出 `javaBuildSystem()`（判 maven/gradle/null）到 `artifacts.ts`，两链路共享。

**门禁**：纯逻辑可脱离 Tauri 单测；`rg "Unresolved compilation problem" src/` 只出现在 `artifacts.ts`
（其它位置出现即泄漏桩文案）。

---

## 阶段 4 · 接线 Run 链路

- [ ] `languages/java/index.ts::planTestRun`：`checkJavaCompiled` → `ensureJavaArtifacts`；
  `onCompileStart` 用 `io.notify({ type:'info', title:'Java Test', … })`；
  失败仍走既有 `notifyBlocked(io, 'Java Test', message)`。
- [ ] `languages/java/index.ts::planMainRun`：同上（`title: 'Java Run'`）。
- [ ] 确认 `prepareJavaRun`（launcher 存在性）仍**先于**闸门（缺 launcher 的指引优先级更高）。

---

## 阶段 5 · 接线 Debug 链路

- [ ] `languages/java/debug.ts`：删除 `ensureJavaCompiled`，`debugJava` 改调 `ensureJavaArtifacts`；
  `onCompileStart` 用 `pushConsole('sys', …)`（保持既有呈现），失败 `pushConsole + notifyDebugError`。
- [ ] 位置不变：仍在后端 dispatch **之前**（JDTLS/host 两条后端都需要可信产物）。
- [ ] `checkJavaCompiled` 全仓无引用后删除导出，并清理 `env.ts` 中失效注释。

**门禁**：`rg "checkJavaCompiled|ensureJavaCompiled"` 只应命中测试（或零命中）。

---

## 阶段 6 · 单元测试（TDD：先看红再写实现亦可，按现有文件习惯）

- [ ] `__tests__/artifacts.test.ts`（新增）：
  - 判定矩阵：`missing` / `outdated` / `stub` / `trusted` / `unknown`（fake stat + fake readBytes）；
  - **顺序**用例：桩且 mtime 新于源码 → 必须判 `stub` 而非 `trusted`（钉住设计决策）；
  - 决策表：maven 自愈成功 / maven 编译失败（断言消息含编译器原文）/ maven 编译成功但仍不可信 /
    gradle 阻断 / 无构建文件阻断；
  - **A6**：`trusted` 时 `runBuild` 调用次数 = 0；
  - **A7**：stat 返回 `null` / 抛错 → `unknown` → `ok=true`。
- [ ] `__tests__/env.test.ts`：补 `findJavaCompiledClass` 返回路径的用例（保留原存在性断言）。
- [ ] Run 接线回归：`planTestRun` 在 `stub` 下返回 `null` 且 `io.notify` 收到消息（沿用现有 fake io 模式）。
- [ ] Debug 接线回归：`debugJava` 在不可信产物下不调用 `startJavaAttach`（若现有测试框架已 mock 该 store）。

**验证**：`npx vitest related src/features/runner/languages/java/artifacts.ts src/features/runner/languages/java/index.ts`

---

## 阶段 7 · 真机手工验收（PRD「手工验收脚本」）

- [ ] 环境：`/Users/tomgs/workspaces/java_space/tomgs-java/learning-algorithm`（本次事故现场）
- [ ] 过期场景：`touch` 源码 → Run → 一次编译提示 + 通过
- [ ] 桩场景：注释 import 保存 → 等 JDTLS 编译 → 恢复 import（不点保存产物）→ Run → 自动编译后通过，
      **不出现** `java.lang.Error: Unresolved compilation problem`
- [ ] 真错场景：写入语法错误 → Run → 阻断 + javac 原文；修正后 Run → 通过
- [ ] 热路径：连续两次 Run，第二次无编译提示
- [ ] 四入口：测试 Run / 测试 Debug / main Run / main Debug
- [ ] 日志核对：`~/.neeko/neeko.log` 无新增异常；junit 报告 `timestamp` 与产物 mtime 关系符合预期

---

## 阶段 8 · 质量门与收尾

- [ ] `pnpm lint:fe`（含 `tsc --noEmit` 与护栏）
- [ ] `pnpm test:fe`（全量前端单测）
- [ ] `pnpm lint:rust` + `pnpm test:rust`
- [ ] `pnpm check:quick`（收尾唯一一次聚合检查）
- [ ] spec 更新：把「产物可信性三判据」写进 `.trellis/spec/backend/dap-domain.md` 或
      `.trellis/spec/frontend/`（按落点唯一性挑一处，`check_agents_md_size.py` 校验体积）
- [ ] commit：`fix(java): refuse stale or placeholder class artifacts (R1-R6)`

---

## 评审要点（start 前请确认）

1. **mtime 严格比较**（不做 ±1s 容差）：宁可多编译一次，也不放过事故窗口。是否接受？
2. **Run 侧自动编译**：Maven 模块在产物不可信时会启动一次 `mvn -q -B test-compile`（首次约 1-3s）。
   是否接受，还是要改成「只阻断 + 给一个『编译后运行』按钮」？
3. **桩判据依赖 ECJ 文案**（`Unresolved compilation problem`）：属实现细节耦合但确定性最高。
   接受，还是坚持后续做诊断门禁（本任务暂不做）？
4. **`read_file_stat` 落位**：跟随 `read_file_size` 放 `shared/api/fileBytes.ts`（不动护栏），
   还是并入 `fileApi.ts` 的 8 命令面（需同步改 `check_file_io_scope.py`）？