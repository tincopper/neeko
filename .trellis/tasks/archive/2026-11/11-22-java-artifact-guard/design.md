# 设计：Java 产物可信性防线

> 配套 `prd.md` / `implement.md`。本文件回答「怎么切、切在哪、为什么这么切、有哪些备选与代价」。

---

## 0. 问题模型：`target/` 是缓存，不是事实

现在的隐性假设是「`target/**/*.class` 存在 ⇒ 可以执行」。这个假设有**两个独立的失效面**：

| 失效面 | 触发条件 | 症状 | 今天的检测力 |
| --- | --- | --- | --- |
| **过期**（stale） | 源码保存后、JDTLS 增量编译落地前点 Run（事故窗口 ~16s） | 跑的是旧逻辑；旧产物若是桩则报 `Unresolved compilation problem` | 无 |
| **污染**（poisoned） | 任一次编译失败 → ECJ 写入错误桩 class（mtime **新于**源码） | 报 `java.lang.Error: Unresolved compilation problem: …`，栈指向源码某行，像"运行期异常" | 无 |

两个失效面必须分别处理：**只比 mtime 修不了污染，只查桩修不了过期**。

```
             ┌─────────────┐   源码保存   ┌──────────────┐
  用户编辑 ──►│ source.java │ ───────────►│ JDTLS 增量编译│
             └─────────────┘   (异步!)     └──────┬───────┘
                    │                             │ 成功 → 真 class
                    │                             └ 失败 → 错误桩 class
                    ▼                                          │
             点 Run/Debug ─────────────────────────────────────┘
                    │
                    ▼
        [今天] 存在性检查 ──通过──► 执行（可能执行旧产物/桩）
```

目标状态：

```
                    ┌──────────── 唯一闸门 ensureJavaArtifacts ────────────┐
   点 Run/Debug ──► │ 存在? → 新鲜? → 非桩?                                │
                    │   任一不满足 → Maven: 一次 test-compile → 复判         │
                    │             → Gradle: 阻断 + 指引                     │
                    └───────────────────────┬──────────────────────────────┘
                                            ▼
                                     可信 → 才放行执行
```

---

## 1. 判定模型（`inspectJavaArtifact`）

### 1.1 状态

```ts
export type JavaArtifactState =
  | { kind: 'trusted';  classPath: string }
  | { kind: 'missing';  expected: readonly string[] }                       // 一条候选路径都没命中
  | { kind: 'outdated'; classPath: string; sourceMtimeMs: number; classMtimeMs: number }
  | { kind: 'stub';     classPath: string }                                  // 字节含 ECJ 桩标记
  | { kind: 'unknown' };                                                     // stat / 字节读不可用
```

`unknown` 是**降级档**，不是错误：它唯一的效果是让调用方退回今天的「存在性」语义（R5）。

### 1.2 判定顺序（顺序本身是设计决策）

1. **存在性**：`findJavaCompiledClass()` 命中 Maven / Gradle 四条候选路径 → 得到 `classPath`；
   全缺失 → `missing`（不需要任何 stat）。
2. **桩**：读 `classPath` 前 256KB，ASCII 搜 `Unresolved compilation problem` → `stub`。
   **必须排在新鲜度之前**：桩的 mtime 可能比源码新，先比 mtime 会把它判成 trusted。
3. **新鲜度**：`stat(classPath).mtimeMs >= stat(source).mtimeMs` → `trusted`，否则 `outdated`。
   任一 stat 返回 `null` → `unknown`。

### 1.3 为什么用「源码 mtime」而不是「上次编译时间戳」

自记时间戳要求**所有**编译路径都经过我们（JDTLS 的增量编译不经过）。任何一条绕过就产生假「新鲜」，
比没有检查更糟。mtime 是唯一由所有编译者共同维护的事实。

已知边界：低精度文件系统（1s 粒度）+ 同秒保存 → 可能判成 trusted。取舍：**偏向多编译一次**，
不做 ±1s 容差（容差会把「保存后 900ms 内点 Run」的真实过期掩盖掉，而那正是事故窗口）。

---

## 2. 闸门与自愈动作（`ensureJavaArtifacts`）

### 2.1 决策表

| 状态 | build system | 动作 | 结果 |
| --- | --- | --- | --- |
| `trusted` | 任意 | 直接放行 | ok，`compiled=false` |
| `unknown` | 任意 | 放行（今天的行为，R5） | ok，`compiled=false` |
| `missing` / `outdated` / `stub` | `maven` | 一次 `mvn -q -B test-compile` → 重新 `inspect` | 见 2.2 |
| `missing` / `outdated` / `stub` | `gradle` | 不编译 | 阻断 + `./gradlew testClasses` 指引 |
| `missing` / `outdated` / `stub` | `null`（无构建文件） | 不编译 | 阻断 + 说明（沿用 `javaBuildGuard` 的判定语义） |

### 2.2 编译后复判

| 编译结果 | 复判 | 输出 |
| --- | --- | --- |
| exit ≠ 0 | — | **阻断**，消息 = 编译器原文（`stderr` 优先，`stdout` 兜底，末尾 ≤ 30 行） |
| exit = 0，`trusted` | ✓ | 放行，`compiled=true` |
| exit = 0，仍 `untrusted` | ✗ | **阻断**：「编译成功但产物仍不可信（输出目录可能非默认）」+ 状态细节 |
| `runBuild` 抛错（无 mvn / IPC） | — | **阻断**：「无法执行编译」+ 原因（沿用 debug 今天的措辞） |

### 2.3 抖动抑制（settle）

`outdated` 时先注入式等待 250ms（`wait` 可注入，单测传 0）再复判一次，覆盖"JDTLS 正在收尾编译"的
常见窗口，避免在 IDE 编译与 Maven 编译之间做无意义竞争。只等一次，不做循环。

### 2.4 契约形状

```ts
export interface EnsureJavaArtifactsArgs {
  ctx: TestActionContext;
  moduleRoot: string;              // resolveJavaRunRoot 的产物
  filePath: string;                // 源文件绝对路径
  io: LangIo;
  /** 编译开始时的呈现回调（Run 走通知 / Debug 走 console），闸门自己不决定 UI 通道。 */
  onCompileStart?: (command: string) => void;
  /** settle 等待，默认 250ms；单测注入 0。 */
  wait?: (ms: number) => Promise<void>;
}

export interface EnsureJavaArtifactsResult {
  ok: boolean;
  /** 阻断原因（ok=true 时 undefined）；已包含「怎么办」。 */
  message?: string;
  /** 本次是否触发了构建（可观测性 / 单测断言用）。 */
  compiled: boolean;
}
```

**闸门只产出决定与文案，不碰 UI 通道**：Run 侧 `io.notify(...)`、Debug 侧 `pushConsole + notifyDebugError`
由调用方保持原样 —— 这是两个链路唯一被允许的差异。

---

## 3. 代码归属与改动面

```
languages/java/
├── artifacts.ts        # 新增：inspectJavaArtifact + ensureJavaArtifacts（唯一闸门）
├── env.ts              # 改：javaCompiledClassExists → findJavaCompiledClass（返回路径）；
│                       #     checkJavaCompiled 退役（调用点只剩 artifacts.ts）
├── debug.ts            # 改：ensureJavaCompiled 删除，改调 ensureJavaArtifacts
├── index.ts            # 改：planTestRun / planMainRun 改调 ensureJavaArtifacts
└── commands.ts         # 不变：buildMavenTestCompileCommand 仍是唯一命令构造点

languages/contract.ts   # 改：LangIo 增 statFile / readBytes
languages/io.ts         # 改：两方法的生产实现（唯一触达 IO 的位置）
shared/api/fileBytes.ts # 改：新增 readFileStat 封装（与 readFileSize 同族）
src-tauri/src/file/commands.rs        # 改：新增 read_file_stat 命令
src-tauri/src/common/file/reader_bytes.rs  # 改：read_file_metadata（Local metadata / WSL·Remote stat）
```

### 3.1 为什么闸门必须在 `languages/java/`，不是通用 runner

- 「什么叫可信产物」是 Java 知识（Maven/Gradle 输出目录、ECJ 桩标记、`test-compile` 命令）；
- 通用层一旦持有它，就等于认识 Java（违反 `contract.ts` 的依赖方向）；
- 现在的 bug 恰恰是**两个链路各自持有同一份 Java 知识**并漂移（Run 不编译 / Debug 只补缺失）。
  收敛到语言模块内的**单一入口**是治漂移的正解，不是再加一层通用包装。

### 3.2 为什么 Run 侧也要自动编译（而今天只有 Debug 有）

Debug 侧加编译是因为「缺产物 → ClassNotFound → 断点永不命中」的静默失败。Run 侧同样的静默失败
只是换了个面具：**产物在、但是旧的/是桩**。两条链路的正确性前提完全一致，所以前置必须一致。
用户心智也只有一条：点 Run 就该等价于「按当前源码跑」。

---

## 4. 新增 IO 原语：为什么不是「读文本」而是新命令

| 方案 | 可行性 | 结论 |
| --- | --- | --- |
| 复用 `LangIo.fileExists` 两次 + 自己算 mtime | ✗ 没有 mtime | 淘汰 |
| 用 `readText` 读 `.class` 判桩 | ✗ `read_file_content` 带 `detect_binary: true`，二进制会被短路/拒绝 | 淘汰 |
| 扩 `read_file_size` 返回结构 | △ 破坏现有调用点（PDF 预览只期望 `u64`） | 淘汰 |
| 前端自造宿主 `stat`（同 `file_exists`） | △ `file_exists` 是宿主本地 `Path::exists`，WSL/Remote 目标失效 | 淘汰 |
| **新增 `read_file_stat`（workspace 寻址，Local/WSL/Remote 三路）** | ✓ 与 `read_file_size` 完全同构，`reader_bytes.rs` 内多 20 行 | **采用** |

`LangIo` 侧的形状与 `readText` 同源（`projectId + relPath + base`），语言模块不感知 worktree：

```ts
statFile(projectId, relPath, base): Promise<{ size: number; mtimeMs: number } | null>;
readBytes(projectId, relPath, base, maxBytes): Promise<Uint8Array | null>;
```

`readBytes` 复用既有 `read_file_bytes` 通道（`shared/api/fileBytes.ts` 已封装，`Response::new(Vec<u8>)`
零 JSON 序列化），无需新后端命令；只要在 `io.ts` 里做一次 `ArrayBuffer → Uint8Array` 与 base64 无关的解码。

> 护栏注意：`tools/guards/checks/check_file_io_scope.py` 把「8 个文件命令的原始 `invoke` 只允许出现在
> `fileApi.ts`」钉死。`read_file_stat` 按 `read_file_size` 的先例落在 `shared/api/fileBytes.ts`
> （跨域字节/元数据通道），**不**加入那 8 条命令面；若实现时决定放进 `fileApi.ts`，必须同步更新该护栏的
> `FILE_COMMANDS` 清单，否则等于绕过护栏。

---

## 5. 桩识别：为什么是「字节标记」而不是「诊断门禁」

| 方案 | 优点 | 缺点 | 结论 |
| --- | --- | --- | --- |
| **A. 读 class 字节搜 `Unresolved compilation problem`** | 确定性；无竞态；不依赖语言服务器状态；Gradle 同样适用；一次 ~KB 级读取 | 与 ECJ 实现细节耦合（标记是 ECJ 固定文案，多年未变） | **采用** |
| B. JDTLS `textDocument/publishDiagnostics` 门禁 | 能拿到真实编译错误原文；不读产物 | 当前**没有诊断存储**（只有 transport 路由）；推送有延迟，正好在事故窗口里不可靠；Gradle/无 LSP 场景失效 | 淘汰（列为后续可选增强） |
| C. 只靠 `mvn test-compile` 的失败 | 无新 IO | 桩往往**比源码新**，Maven 增量编译会认为「已是最新」而跳过 → 检测不到 | 不足，仅作自愈动作 |
| D. 事后从 JUnit 输出识别并给文案 | 零成本 | 已经跑了桩（用户仍看到一次失败）；Run 链路没有 console 钩子（`inspectConsoleLine` 只在 debug 线） | 可作补充，不是防线 |

标记常量命名为 `ECJ_ERROR_STUB_MARKER`，集中在 `artifacts.ts` 顶部并注明来源与失效条件
（ECJ 文案变更 ⇒ 该判据失效，退化为「不识别桩」，不会误伤正常产物）。

---

## 6. 文案契约（R6）

阻断消息模板（英文，与现有 Java 侧消息一致）：

```
<what>  Java test class com.x.ArrayTest3 is not runnable.
<why>   target/classes/com/x/ArrayTest3.class is an Eclipse compile-error placeholder
        ("Unresolved compilation problem"), not real bytecode.
<next>  Fix the compile errors and retry; the artifact is rebuilt automatically for Maven modules.

<compiler output tail>
```

- `what` 指明目标（用例类 FQCN）；
- `why` 用**判据名**（missing / outdated + 两个 mtime / stub）而不是"未知错误"；
- `next` 给可执行动作（重试 / 修编译错误 / `./gradlew …`）；
- 编译失败必须附编译器原文末 ≤30 行 —— 这是用户修代码的唯一线索。

禁止文案：`Unresolved compilation problem` 单独出现（那是桩内文案，用户无法据此行动）。

---

## 7. 竞态、边界与性能

| 场景 | 处理 |
| --- | --- |
| JDTLS 正在编译，Run 同时触发 | `settle 250ms` 后复判；仍不可信才编译 |
| 本闸门与 JDTLS 并发写 `target/` | 不做锁（跨进程无可靠锁）；Maven 写 class 为整体替换，最坏情况多一次编译。登记为已知边界 |
| 多模块聚合根 | `moduleRoot` 已由 `resolveJavaRunRoot` 下沉到子模块；源码/产物 relPath 均以该根为 base |
| 源文件被删除 / 重命名 | `stat(source) = null` → `unknown` → 放行（今天行为），不误阻断 |
| 生成源码（Lombok / annotation processor） | 产物来自 `mvn test-compile`，其 mtime 必然新；不额外处理 |
| 超大 class | 只读前 256KB；标记在常量池，实际 class 远小于该值 |
| 性能 | 热路径 = 1 次存在性探测 + 1 次 ≤256KB 读 + 2 次 stat，**0 次构建**；仅不可信时才付一次 Maven 启动成本 |

---

## 8. 兼容与回滚

- **无持久状态、无迁移**：回滚 = revert 单个 commit；
- **无命令形态变更**：`buildJavaRunCommand` / `buildJavaDebugCommand` 逐字节不变（有现有 golden 单测）；
- **降级优先**：任何新探测的失败都落到 `unknown`（= 今天的行为），不会把原本能跑的工程变红；
- **可观测开关**：`compiled` 字段进现有 console/日志，便于事故复盘（可选：环境变量静默编译提示）。

## 9. 后续（不在本任务）

1. **诊断门禁**：建立 `publishDiagnostics` 快照服务后，可在闸门前给出**未运行即可见**的编译错误列表（体验更好，且能覆盖 `unknown` 档）；
2. **Run 会话的桩文案识别**：`inspectConsoleLine` 目前只服务 debug 线，若把不变式钩子提升到 Run 会话，可作为第四道兜底；
3. **Gradle 自动编译**：待 `gradlew`/`gradlew.bat` 跨平台形态收口后再评估。

## 10. 验收映射

| AC | 由哪个设计点满足 |
| --- | --- |
| A1 事故复现 | §1.2 顺序（桩判定） + §2.1 |
| A2 过期自愈 | §1.3 + §2.1 maven 行 |
| A3 源码真错 | §2.2 第一行（编译器原文） |
| A4 桩拒执行 | §1.2 第 2 步 + §6 |
| A5 Gradle | §2.1 gradle 行 |
| A6 热路径零构建 | §7 性能行 |
| A7 降级 | §1.1 `unknown` + §8 |
| A8 单点实现 | §3 代码归属 |
| A9 单测 | §2.4 注入式契约（`wait` / fake io） |
| A10 门禁 | `implement.md` 验证段 |
