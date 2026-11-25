# 会话显示名（Run / Debug）

> Run（Task Console）与 Debug（DAP 面板）的**会话标签**如何构造、如何投影。
>
> 本文只讲「名字」这一件事：名字从哪来、在哪变形、谁不许变形。会话状态本身见
> [状态管理](./state-management.md)「Debug 多会话的四个单源点」。

---

## 场景：会话显示名的构造与投影（2026-11-24）

### 1. Scope / Trigger

- Trigger：Debug 支持同项目多会话后，两个面板都要把「调试/运行目标」显示成人能区分的标签。
  连续踩了三次同类问题：
  1. 只显示函数名 ⇒ 不同包/类/crate 里的同名用例在 selector 里无法区分；
  2. Run 走「配置名 → 回退命令」⇒ 拿不到语言名就显示整行 shell 命令，与 Debug 口径分叉；
  3. 同一个名字在徽标里太长、把工具栏按钮挤开；Console tab 160px 被硬裁成看不出差异的前缀。
- Scope：`features/runner/languages/**`、`shared/utils/sessionLabel.ts`、
  `features/runner/components/DebugSessionBadge.tsx`、
  `features/task/components/TaskConsolePanel.tsx`、`shared/store/taskStore.ts`。

### 2. Signatures

```ts
// ① 语言无关原语（features/runner/languages/sessionName.ts）
function mainSessionLabel(verb: SessionVerb, scope?: string | null): string;
function pathSegment(path: string | null | undefined): string | undefined;

// ② 各语言唯一构造点（features/runner/languages/<lang>/names.ts）
function goTestSessionLabel(verb, testCase, scope?): string;     // <verb> test|benchmark: <pkg>.<case>
function goMainSessionLabel(verb, scope?): string;
function rustTestSessionLabel(verb, testCase, scope?): string;   // <verb> test: <crate>::<case>
function rustMainSessionLabel(verb, scope?): string;
function javaTestSessionLabel(verb, filePath, testCase): string; // <verb> test: <FQCN>[$(Nested)]#<method>
function javaMainSessionLabel(verb, filePath): string;
function tsTestSessionLabel(verb, testCase, filePath): string;   // <verb> test: <file>:<case>

// ③ 显示层投影（shared/utils/sessionLabel.ts，纯函数零依赖）
function stripSessionVerb(label: string): string;   // 去 `Debug `/`Run `
function fullSessionLabel(label: string): string;   // 下拉 / 悬停 title
function shortSessionLabel(label: string): string;  // 徽标 / Console tab

// ④ 消费面：RunPlan.label 必填；RunTaskOptions.name 可选但优先于配置名
interface RunPlan { cwd: string; command: string; configId: string; label: string }
interface RunTaskOptions { name?: string; … }
```

### 3. Contracts

1. **名字只有一个构造点，且住在语言模块里**。语言模块是唯一知道「作用域怎么算」的地方
   （Go 包目录 / Rust crate / Java FQCN / TS 文件段）。通用层（`taskStore`、
   `TaskConsolePanel`、`DebugSessionBadge`）**只消费，不构造**，也不出现任何语言字面量
   （红线 15）。
2. **Run 与 Debug 只差动词**。同一个目标在两个面板里的名字必须逐字相同，除首词
   （`Run` / `Debug`）外。否则「同一事实两个名字」必然演化成两个含义。
3. **形态与退化规则只有一个实现**（`sessionName.ts`）。语言只提供作用域；`<verb> main: <scope>`
   的形态、以及「作用域缺失 / 等于 `.` / 等于 `main` 时不显示」的退化规则不得在各语言
   `names.ts` 里各写一份。
4. **`RunPlan.label` 必填**，没有可选退路。缺省会让 `taskStore.resolveTaskName` 回退成
   `command` —— 那正是「Console tab 显示整行命令行」的成因。程序化运行
   （`runTask(command, configId, { name })`）必须传 `name`。
5. **作用域必须能区分同名目标**。这是作用域存在的**唯一理由**：
   - 有作用域 ⇒ 进名（`Run test: pkg/math.TestAdd`）；
   - 区分不了 ⇒ 不进名（`Run main`，不是 `Run main: .` / `Run main: main`）。
6. **Run 与 Debug 的作用域输入必须同源**。Rust 的 Debug 用
   `resolveCargoManifestDirForFile`（该文件所属 crate），而 Run 的**命令**用
   `resolveCargoManifestDir`（项目根 —— `cargo test` 从根跑才编所有 workspace 成员，
   这个语义不能改）。因此**会话名单独用文件所属 crate 探测**，不得复用命令那份。
7. **投影只发生在显示层，不改会话名**。`configName` / `RunPlan.label` 用于启动配置、
   适配器与日志，必须完整稳定。短名 / 去动词只发生在组件渲染时。

### 4. Validation & Error Matrix

| 输入 | `mainSessionLabel` | `shortSessionLabel` |
|---|---|---|
| `('Run', 'cmd/agent')` | `Run main: cmd/agent` | `agent` |
| `('Debug', 'neeko')` | `Debug main: neeko` | `neeko` |
| `('Run', '.')`（Go 根包） | `Run main` | `main` |
| `('Run', 'main')` | `Run main` | `main` |
| `('Run', '')` / `null` / `undefined` | `Run main` | `main` |
| `Debug test: com.acme.Outer$Inner#test1` | — | `Inner#test1` |
| `Run test: neeko::parse_simple` | — | `parse_simple` |
| `Run test: src/a.test.ts:adds` | — | `adds` |
| 无动词前缀（`cfg`） | — | `cfg`（原样） |
| 空串 / 全空白 | — | 原样返回（调用方决定占位文案） |

`fullSessionLabel` 恒等于「去掉动词前缀后的完整名」；对 `Run test: pkg/math.TestAdd`
返回 `test: pkg/math.TestAdd`（种类前缀保留，因为下拉里需要它区分 test / benchmark / main）。

### 5. Good/Base/Bad Cases

- **Good**：`Run test: pkg/math.TestAdd` / `Debug test: pkg/math.TestAdd` —— 只差动词，
  包目录让同名用例可区分。
- **Base**：`Run main: cmd/agent` —— 根包 main 退化成 `Run main`（区分不了就不显示）。
- **Bad（已修，勿回退）**：
  ```
  ✗ Debug test: TestAdd          // 只有方法名：两个包的 TestAdd 一模一样
  ✗ Debug main: .                // 退化规则缺失：根包把当前目录重复一遍
  ✗ Run test: proj::parse_simple // Run 用了项目根 crate，Debug 却显示真实 crate
  ✗ RunPlan.label 可选            // 缺省 ⇒ taskStore 回退成整行 shell 命令
  ✗ Console tab: title={`${name}\n${command}`}   // 把执行命令塞进标签
  ```

### 6. Tests Required

| 断言点 | 用例 |
|---|---|
| Run/Debug 只差动词（四语言全覆盖） | `languages/__tests__/sessionNames.test.ts` |
| main 名退化规则唯一（`.` / `main` / 空 / null） | 同上「main 名：Run/Debug 同形，且退化规则唯一」 |
| Rust Run 用文件所属 crate（workspace member） | 同上「workspace member 的 Run label 用该文件所属 crate」 |
| `pathSegment` 兼容 POSIX / Windows 分隔符 | 同上 |
| 短名投影：Java `$` 嵌套类、Go 包、Rust crate、TS 文件段 | `shared/utils/__tests__/sessionLabel.test.ts` |
| 徽标短名 + `title` 全名（下拉不截断） | `components/__tests__/DebugSessionBadge.test.tsx` |
| Console tab 短名 + 全名 title、title 不含命令 | `features/task/__tests__/TaskConsolePanel.tabs.test.tsx` |
| `RunPlan.label` 真的带出语言名 | `languages/__tests__/registry.test.ts` |
| 显式 `name` 优先于 `command`，且重跑复用 tab 时刷新 | `features/task/__tests__/taskStore.console.test.ts` |

**变异验证要求**：涉及「名字该显示什么」的断言必须能证明**撤销修复即红**。
本轮三条均已验证（短名截断、`Run main: .`、Rust member crate）。

### 7. Wrong vs Correct

#### Wrong（三份 main 名规则）

```ts
// languages/labels.ts —— 通用层替语言决定退化语义
export function mainRunSessionName(scope) {
  const trimmed = scope?.trim();
  return trimmed && trimmed !== 'main' ? `Run main: ${trimmed}` : 'Run main';  // 漏了 '.'
}

// languages/go/names.ts —— 复制一份，退化规则不同
export function goMainSessionLabel(verb, scope) {
  return scope ? `${verb} main: ${scope}` : `${verb} main`;                    // 什么都没判
}

// languages/rust/names.ts —— 再复制一份
export function rustMainSessionLabel(verb, scope) {
  return scope ? `${verb} main: ${scope}` : `${verb} main`;
}
```

#### Correct（一份形态 + 一份退化，语言只给作用域）

```ts
// languages/sessionName.ts —— 形态与退化规则唯一实现
export function mainSessionLabel(verb: SessionVerb, scope?: string | null): string {
  const trimmed = scope?.trim();
  if (!trimmed || trimmed === '.' || trimmed === 'main') return `${verb} main`;
  return `${verb} main: ${trimmed}`;
}

// languages/<lang>/names.ts —— 只决定作用域，委托形态
export function goMainSessionLabel(verb, scope?) { return mainSessionLabel(verb, scope); }
export function rustMainSessionLabel(verb, scope?) { return mainSessionLabel(verb, scope); }
export function javaMainSessionLabel(verb, filePath) {
  return mainSessionLabel(verb, deriveJavaFqcn(filePath));
}

// store/debug/sessionSlice.ts —— Application entries 直跑走同一个原语
runEntry: (projectId, entry) =>
  useTaskStore.getState().runTask(entry.runCommand, `entry-run:${entry.id}`, {
    name: mainSessionLabel('Run', entry.name),
  }),
```

**判据（可迁移）**：当一个字符串模板在 N 个语言目录里出现 N 次，把**形态 + 退化规则**
抽到共享原语、只留「输入怎么算」在语言侧。复制模板比复制数据更危险 —— 数据错了立刻可见，
模板错了要等某个边界输入才暴露（本次是根包 `.`）。

---

## 与语言模块护栏的关系

`features/runner/__tests__/architecture.test.ts` 的护栏 1 / 6 / 9 仍然生效：

- 通用层（`shared/utils/sessionLabel.ts`、`shared/store/taskStore.ts`、
  `TaskConsolePanel.tsx`）**不得**出现语言字面量 —— 名字里的语言知识全部留在
  `languages/<lang>/names.ts`；
- `names.ts` 与其他语言模块一样不直接触 IO（护栏 6）；
- 文件名不得以语言关键词开头，除非住在 `languages/<lang>/`（护栏 9）。
