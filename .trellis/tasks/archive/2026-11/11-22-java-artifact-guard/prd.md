# Java 运行/调试不再执行过期或编译占位的 class：产物可信性防线

## 背景：一次真实事故（证据而非推测）

| 时刻 | 事实 | 证据 |
| --- | --- | --- |
| 21:17:16 | 源码保存，**已含** `import java.util.List;` | `ArrayTest3.java` mtime |
| 21:17:27 | 点运行单测 → 失败：`java.lang.Error: Unresolved compilation problem: List cannot be resolved to a type`（`ArrayTest3.java:11`） | `.neeko/junit-reports/TEST-junit-vintage.xml` `timestamp` |
| 21:17:43 | JDTLS 增量编译产出正确 class | `target/classes/.../ArrayTest3.class` mtime |
| 之后 | 同一命令复跑：`1 tests successful` | 手工复跑 |

失败时被执行的那个 class 的 `test1()` 方法体（`javap -c` 实测）：

```
0: new  #17  // class java/lang/Error
4: ldc  #19  // String "Unresolved compilation problem: \n\tList cannot be resolved to a type\n"
6: invokespecial #21  // java/lang/Error."<init>"
9: athrow
```

即 Eclipse JDT 编译器（ECJ）在源码编译失败时仍会产出 class，把出错位置替换为
`throw new Error("Unresolved compilation problem: …")`（javac 不会产出任何 class）。语言服务器是这类
「错误桩」class 的产出者，而它是**异步**的。

**结论：本次失败与源码无关，是执行了过期产物。** 更深一层：`target/` 对本产品是一个**没有任何
所有权与有效性约束的缓存**，当前把它当成可信输入。

## 现状事实

| # | 事实 | 位置 |
| --- | --- | --- |
| 1 | 编译预检**只判存在性**（`javaCompiledClassExists` 命中任一候选即通过） | `languages/java/env.ts:85`、`:134` |
| 2 | Run 链路（测试 / main）只预检，**从不编译** | `languages/java/index.ts:59`、`:80` |
| 3 | Debug 链路仅在**产物缺失**时跑一次 `mvn -q -B test-compile`；桩 class 算「存在」→ 不触发 | `languages/java/debug.ts:92` |
| 4 | 桩 class 与真 class 对「存在性」不可区分 | 事故字节码 |
| 5 | 桩的 mtime 可能**新于**源码（ECJ 编译失败也写文件）→ 单纯比 mtime 也判不出 | ECJ 行为 |
| 6 | `LangIo` 无 stat / 字节通道，语言模块只能判存在与读文本 | `languages/contract.ts:95-137` |
| 7 | `read_file_size` / `read_file_bytes` 已存在（workspace 寻址 + target 侧 stat），但未接入语言模块 | `shared/api/fileBytes.ts` |
| 8 | Gradle 刻意不自动编译（`./gradlew` 跨平台形态成本） | `languages/java/commands.ts:195-205` |
| 9 | 会话输出不变式（0 用例）只挂在 **debug** 会话线 | `store/debug/eventsSlice.ts:97` |

## Requirements

### R1 · 产物可信性三判据

一个 class 可被执行，当且仅当同时满足：

1. **存在**：`<module>/target/{classes,test-classes}/<FQCN>.class`（或 Gradle 输出目录）命中；
2. **新鲜**：class 的 mtime **不早于**对应源码的 mtime；
3. **非桩**：class 不是 ECJ 编译错误桩（不含 `Unresolved compilation problem` 标记）。

任一不满足即视为「不可信产物」，**不得**交给 JUnit 执行。

### R2 · 单一闸门，Run 与 Debug 共用

判定与修复动作只有一处实现，测试 Run、main Run、测试 Debug、main Debug 全部经同一入口。
今天「Run 不编译 / Debug 只在缺失时编译」的漂移必须消失（两条链路的行为差异只能来自调用方上下文，
不能来自各自的判定代码）。

### R3 · 可编译则一次性自愈

不可信产物遇到 Maven 模块时：触发**一次** `mvn -q -B test-compile`，然后重新判定：

- 编译成功且产物转为可信 → 放行（用户不必退出后重跑）；
- 编译失败 → 阻断，并展示**编译器原文**（不是「Unresolved compilation problem」这种桩内文案）；
- 编译成功但产物仍不可信（输出目录非默认等）→ 阻断并说明。

一次运行最多触发一次编译，不做重试循环。

### R4 · 不可编译则给指引，绝不静默执行

Gradle 模块不做自动编译（沿用既有决策）：不可信产物 → 阻断 + 指引
（`./gradlew testClasses` / `./gradlew compileTestJava`）。

### R5 · 降级不回归

- stat / 字节读不可用（IPC 失败、平台不支持、文件被删）→ 判定退化为「存在性」（今天的行为），
  **不得**因探测抖动而误阻断或误放行；
- 正常热路径（产物新鲜）**零构建调用**，只有 1~2 次 stat + 1 次小文件字节读；
- 不改命令形态、选择器、classpath 拼接、Debug attach 时序。

### R6 · 可解释

阻断消息必须回答三个问题：**哪个产物不可信**（路径 + 判据名）、**为什么**（过期 / 桩 / 编译失败原文）、
**怎么办**（重试即可 / 先修编译错误 / 手工构建命令）。

## Non-goals

- 不做 Gradle 自动编译；
- 不引入 JDTLS diagnostics 门禁（可作为后续独立任务：诊断推送有延迟与缓存竞态，且当前无诊断存储）；
- 不改 JUnit Launcher 命令、`-m` 选择器、`@Nested` 内层类链；
- 不改 Debug 的 jdwp attach 时序与后端 dispatch。

## Acceptance Criteria

- [x] **A1 复现事故**：构造「源码已修好、`target/` 里是桩」的状态点 Run → 不再出现
  `java.lang.Error: Unresolved compilation problem`，而是自动编译后正常执行（Maven）。
- [x] **A2 过期产物自愈**：源码 mtime 晚于 class → 点 Run 触发一次编译（控制台/通知可见编译提示），
  成功后直接跑新产物，无失败。
- [x] **A3 源码真错**：改坏源码后点 Run → 阻断，消息含编译器原文（如 `cannot find symbol`）与「未执行测试」。
- [x] **A4 桩拒执行**：桩状态且 Maven 编译仍失败 → 阻断消息明确指出「产物是编译错误占位类」，全程不启动 JUnit。
- [x] **A5 Gradle**：Gradle 模块不可信产物 → 阻断 + `./gradlew` 指引，无 `mvn` 调用。
- [x] **A6 热路径零构建**：产物新鲜时一次 Run 的 `runBuild` 调用次数为 0（单测断言）。
- [x] **A7 降级**：stat 抛错 / 返回 null → 判定结果与今天一致（存在即通过），有单测覆盖。
- [x] **A8 单点实现**：`rg "test-compile"` 在 runner 语言模块内只有一处命令构造点被闸门调用；
  Run 与 Debug 调同一入口（单测 + 代码结构）。
- [x] **A9 单测**：判定函数为纯函数，覆盖 fresh / missing / outdated / stub / unknown × maven / gradle 组合。
- [x] **A10 门禁**：`pnpm lint:fe`、`pnpm test:fe`、`pnpm lint:rust`、`pnpm test:rust` 全绿。

## 手工验收脚本（真实工程）

> 代码级验收已由单测覆盖（A1-A4 的判定矩阵 + 决策表、顺序用例变异验证）。
> 真机 UI 验收待人工确认（需在 Neeko 里点 Run/Debug）。

工程：`/Users/tomgs/workspaces/java_space/tomgs-java/learning-algorithm`

1. **过期**：`touch src/main/java/com/tomgs/algorithm/array/ArrayTest3.java` → 点 Run → 应看到一次编译提示 + 通过；
2. **桩**：把 `ArrayTest3` 里 `List` 的 import 注释掉保存，等 JDTLS 编译 → 恢复 import（不保存产物）→ 点 Run →
   应自动编译后通过，而不是 Error；再故意留一处语法错误 → 点 Run → 应阻断并显示 javac 原文；
3. **热路径**：连续点两次 Run，第二次不应有任何编译；
4. 四个入口都验：测试 Run / 测试 Debug / main Run / main Debug。

## Notes

- 事故根因不等于「用户少了 import」：源码当时是好的；**产物不是**。
- 本任务不修改用户工程，只修 Neeko 的 Java 运行前置。
