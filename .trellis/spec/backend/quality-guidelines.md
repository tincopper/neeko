# 质量指南

> Rust 后端开发的代码质量标准。

---

## 概述

后端的质量门禁是 **`cargo check`**（CI 三平台）与 **`pnpm lint:rust:all-targets`**
（= `cargo fmt --all -- --check` + `cargo clippy --all-targets -- -D warnings`，local / push / CI 三档共用同一条命令）。
提交档另有一条 lib-only 的快检查 `pnpm lint:rust`（`fmt + clippy lib`，暖缓存 ~10s）——它不再进 CI：
全目标口径已覆盖 lib，重复跑只增延迟。测试是 **`pnpm test:rust`**（本地 push 档与 CI 共用）。

质量门禁配置：
- Clippy lint 级别在 `src-tauri/Cargo.toml` 的 `[lints.clippy]` 和 `[lints.rust]` 段定义
- Strict deny lints 在 `src-tauri/src/lib.rs` 的 `#![deny(...)]` 属性中声明
- Rust 代码格式通过 `src-tauri/.rustfmt.toml` 控制（如存在）或使用默认配置

平台特定代码使用条件编译。

### Pre-Development Checklist（后端平台相关）

> 触及 `src-tauri/src/**/*.rs` 前必检，AI 在 `trellis-before-dev` 阶段注入本指南时逐项确认。

- [ ] **平台判断先行**：本次改动是否新增/修改平台专属逻辑（`target_os = "macos"/"windows"/"linux"` / `unix` / `windows`）？若是，是否已确定主题归属（`platform/<theme>/` 或独立模块 `job_object`/`wsl`）？
- [ ] **定义与使用点同 cfg（平台 cfg 独占消费者）**：平台专属 `use` 引入名 / 局部 `let` 绑定名，是否会被某个平台把全部使用点都编译掉？是则把定义收进唯一消费者的作用域 —— `use` 加同条件 `#[cfg(...)]`，或在被门控的测试函数内**局部 `use`**（最紧作用域，天然不会 unused）；`let` 挪进平台块，或给每个平台补一条真实判据（如 reveal 测试的 Linux 分支）。**`#[cfg(test)]` 模块不是免检区**（`factory.rs` 的 `ExecError`、`instance.rs` 的 `info` 都只被非 Windows 的测试消费 → Windows 红）；成对门控（`#[cfg(unix)]` + `#[cfg(windows)]` 各消费一次）不违规。历史三连：`fonts.rs` 2026-09（Linux/Windows 红）、`commands.rs`/`factory.rs`/`instance.rs` 2026-10（Linux 与 Windows 各红一处）。
- [ ] **Platform Adapter 分层**：多平台/单平台专属实现是否已抽入 `src-tauri/src/platform/<theme>/`（`mod.rs` 仅 `mod` + `pub use` 门控，业务代码无 `#[cfg]` 块）？独立模块（`job_object`/`wsl`）是否豁免但仍保持 import 门控？
- [ ] **门控粒度 ≥ 作用域粒度（测试域硬禁令）**：测试域（内联 `#[cfg(test)] mod tests` / 外部 `#[cfg(test)] mod tests;` 的 `tests.rs` / `#[cfg(all(test, …))]` item）里的平台 `#[cfg]` 是否只挂在 **item 声明**上（整测试 / item 级 gated const / helper）？**禁止**挂在语句 / 裸块 / 断言 / match arm / 字段 init 上 —— 那是 `unused_*` 与「断言在非目标平台静默消失」的共同温床。三条正路：① 平台断言 → 按平台命名的**整测试**（平台维度上移测试名）；② 平台常量 / 夹具 → item 级 `#[cfg]` const / helper（每平台一条真实腿，无腿平台给空 stub，如 `common::testing::make_executable`）；③ 差异本身 → `platform/<theme>/` 适配器数据。护栏 `check_platform_cfg_placement`（判据=附着位置，零容忍）。
- [ ] **本地门禁 ≠ 跨平台门禁**：`pnpm lint:rust`（fmt + clippy）只在宿主机（macOS）跑，平台 `unused_imports` / `unused_variables` 问题需靠 `pnpm guards run --only check_platform_imports`（独占消费者）与 `check_platform_cfg_placement`（门控粒度，已接入 `pnpm lint`）或 CI 三平台矩阵兜底；收尾是否已跑一次 `pnpm check:quick`（它复用框架 lint 档，含这两条护栏）且通过？—— **不需要**再单独跑 `pnpm lint`。

---

## 保证强度对齐（设计期三问）

> 2026-10 CI 事故的类：**实际保证弱于下游假定保证，差额由环境时序填补**（慢机 / 冷 FS /
> 调度把差额暴露成红）。同一类在本仓出现过三次：写入权凭证、就绪等待、门禁短路。
> 设计任何「异步生产者写共享状态 / 有界等待 / 门禁编排」时先答三问；答案要落到**结构**上
> （类型 / 凭证 / 事件），不落到「记得检查 / 把预算调大」上。
> 不变量台账：`tools/guards/ledger/invariants.json`（三条对应条目）。

1. **写入者问 —— 谁有权写？凭证活多久？状态活多久？**（生命周期对齐）
   - 反例：写权 = 「持有某个 `Arc` 克隆」⇒ 凭证寿命 = 进程，状态寿命 = 挂载周期；
     差额 = 释放后晚到推送复活已作废槽位（macOS 槽位竞态，2026-10）。
   - 正解：写权 = **可失效的显式凭证**（票号 `MountTicket`：私有字段唯一签发方 +
     写入路径签名强制携带 + 释放时先吊销票再删快照）。判据：无凭证写入**编译不过**；
     凭证失效后晚到写入被拒且不 emit。落点：`concurrency-guidelines.md` §后台线程资源所有权 6。
2. **等待者问 —— 我等的是事件还是时间？超时进错误还是进状态？**（强度对齐）
   - 反例：`RECALC_WAIT_TIMEOUT`（1500ms）被当成「必然就绪」的保证 ⇒ 冷 FS 上超时被映射进
     `Err`，测试 `expect` panic（windows-latest，2026-10）。
   - 正解：等待是**延迟优化**（事件驱动 + 预算只防死锁），正确性归推送事件；未就绪是
     一等状态（`WorkspaceActivation::Pending`，serde tag = `state`），**超时不得进入错误空间**
     （pull 分支同步现算 ⇒ 恒 `ready`）。
3. **门禁问 —— 这个信号会被别的信号短路吗？红的时候暴露频率如何？**（独立性与暴露频率）
   - 反例：`backend-test needs backend-check` ⇒ 静态检查红一周，测试信号被隐藏一周，
     测试层 flaky 积压到修复当天才第一次现身（2026-10）。
   - 正解：检查类 job 与证据类 job（test / coverage）**独立并行**（`frontend-build` 早已如此：
     自带 tsc、不 needs check）；护栏 `check_gate_topology` 的 **A4** 判据钉住 `*-check`
     不得出现在 `*-test` / `*-coverage` 的 `needs` 里。

---

## 依赖契约与实际运行时同代（类型假绿）

> 2026-10 `dsh-neeko` 事故的类：**类型检查跑在一份运行时不存在的 API 上**。
> `tsc` 全绿、测试全绿、构建成功 —— 而 `dsh --profile neeko` 启动即崩。

### 事故形态

插件声明并开发依赖 `@deepseek-ai/dsh-*@0.1.0-rc.6/rc.8`，宿主 CLI 实际加载 `0.2.0-rc.2`：

```
类型检查看到的：  dsh-user-questions 0.1.0-rc.8   （devDependencies）
运行时真实加载：  dsh-user-questions 0.2.0-rc.2   （宿主自带 peer）
```

`userQuestions.registerProvider()` 在 rc.8 存在、在 rc.2 已被移除，且 `UserQuestionProvider`
类型在 rc.2 的公开导出里也消失了。于是 `tsc` 通过**毫无意义** —— 它校验的是一份不存在的契约。
同一事故还有两个同族缺陷：`session.events`（属性）→ `snapshotEvents()`（方法）、
`assistant/chunk`（事件）→ `assistant/message` + 独立的 `agent/assistant-stream` 通道。

### 判据（可机器检查）

1. **`peerDependencies` 与 `devDependencies` 必须同代。** dev 依赖落后是假绿的**直接原因**：
   它让类型检查对着旧契约通过。只改 peer 不改 dev 等于没修。
2. **`peerDependencies` 必须能覆盖宿主实际版本。** 写宽范围（`^0.1.0`）而实际只支持
   `0.2.x` 是撒谎；范围如实收窄、并在 README 写明支持代际。
3. **上游包的类型若 import 其自身 devDependency，必须显式补为精确版本。**
   例：`dsh-llm@0.2.0-rc.2` 的 `.d.ts` import `@deepseek-ai/dsh-attachment`，而后者只是它的
   devDep。用 npm `latest`（`^0.0.1-rc.1`）会报 `has no exported member`；必须写 `0.2.0-rc.2`。
4. **API 换代先查权威类型定义，不猜。** 权威源是上游包的 `lib/types/*.d.ts`
   （如 `SessionEventMap`、`AssistantStreamFrame`），不是旧代码、不是文档摘要。
5. **依赖升级后必须从干净 `node_modules` 复验一次。** 增量安装会保留旧解析结果，
   让「版本范围写错」看起来是通过的。
   判据：`rm -rf node_modules && pnpm install && tsc` 必须与增量安装同结果。
6. **子包不得自带 `pnpm-workspace.yaml`。** 它会把自己变成**独立 workspace 根**，
   于是根的 `overrides` / 单实例收敛规则**全部失效**。
   实测：`packages/dsh-neeko/pnpm-workspace.yaml`（原本只为 `dsh plugin install` 绕
   release-age 门禁）导致 `@deepseek-ai/schemastery` 解析出 3.18.4 与 3.18.5 两份，
   两份 `.d.ts` 顶层声明同名类型 → `TS6200` 标识符冲突。而根 `overrides` 根本无法介入。
   修法：删子包 workspace 文件，把需要豁免的包提升到**根** `overrides`（本仓已有
   `@codemirror/view` 先例）。判据：`ls packages/*/pnpm-workspace.yaml` 必须为空；
   同一依赖在 `node_modules/.pnpm/` 下只应有一份。

### 测试形态要求

「能跑通」的测试不足以区分两种实现。反证导向：

- 断言**注册在哪个 seam 上**（`user-questions/request` waterfall），而不只是「某个 provider 被登记」。
- 用**变异验证**测试有效性：把 `next()` 改成不调用（会让每个 agent 永久挂起），
  测试必须变红。本仓实测过：早期版本 58 条全绿而该变异不可见 —— 那就是假绿本身。
- 监听器实现**不要用 `as never` 之类的 cast** 绕过真实签名。能结构化满足真实 `Context`
  的接口才让「用错 API」成为编译错误，而不是运行时崩溃。

### 拆控制器时，必须同时测“接缝”（controller ↔ 输入 ↔ 视图）

> 2026-10 `dsh-neeko` TUI 事故的类：**两轮审核、三个 Block 全部落在同一条缝上**。

把一个胖类拆成纯控制器后，控制器本身很容易测得很漂亮（状态机 9 条全绿），
而**连接它们的那 30 行胶水**（键位路由、提交分流、重绘时机）零覆盖 ——
缺陷全在那里。实测漏网过的三例：

1. 待处理的自由输入提问：`submit()` 不检查交互态 → 答案被发给模型，提问永不回答；
2. 同一个交互态下 ESC：审批分支有、提问分支没有 → 唯一出路是退出整个 TUI；
3. `/clear` 只清视图容器，而 flush 按数据数组全量重建 → 下一个事件把整段对话复活。

- 正解：每次抽控制器，**同时**补一条“从真实输入到控制器→再回到视图”的胶水测试
  （本仓 `tests/tui-interaction-glue.spec.ts`：真键盘字节 + 真提交 + 真容器断言）。
- 判据：把胶水行删掉，测试必须变红（上面三条都做了变异验证）。
- 推论：**“纯函数覆盖率 100%”不能作为拆分完成的标志**，它只说明控制器没 bug，
  不说明用户能用。同构教训已在 `implement.md` 写过一次（`suggestCommands()` 写了
  纯函数却没接线）—— 重复出现说明需要机制而非记忆。

### 异步测试不要 await 一个“等输入才会 settle”的 promise

写胶水测试时，`await openApproval()` 再按键是**死锁**（promise 只在路由按键后 settle），
症状是 5s 超时而不是断言失败 —— 很容易被误读为“实现坏了”。
正解：得到 promise 引用就按键，最后才 `await expect(p)`；审批/提问/abort 三类都同理。

### 频率契约测试：断言“调了几次”，不只是“算得对”

> 2026-10 `dsh-neeko` TUI 事故的类：**性能回退对值断言完全隐身**。

一个方法把 `readFacts()` → 全量日志快照 + 投影读 + 同步文件读。单元测试全绿（值都对），
但它被调用在**每个流式 chunk** 上（≈每 token 一次）。实测：50 次调用 → 50 次全量折叠。

- 正解：对热路径上的“昂贵依赖”写**调用次数**断言： 
  `for (50次) status.setTiming(...)` → `expect(readFacts).toHaveBeenCalledTimes(0)`。
- 这类测试不需要性能测量、不 flaky，且直接钉住“谁被允许在热路径上做重活”。
- 同理适用于：每个事件重绘（`requestRender` 次数）、每个 chunk 的日志 fold、
  每个按键的磁盘读。选一个能计数上的注入点（本仓的 `readFacts`）即可。

### 把快路径换成慢路径（合并入口时最常翻的车）

合并两个方法看起来很干净（“少一个 API，少一帧半更新”），但如果两者的**依赖成本**
不同，合并就是性能回退：

- 真实案例：`setTiming()`（纯内存，每 chunk 调）+ `refresh()`（全量 fold，每事件调）
  → 合成 `update()`（每次都重读）→ 流式热路径从零 I/O 变成每 token 全量 I/O。
- 判据：合并前先问“两个方法被调用的**频率**是否相同”，不同就不能合。
- 正解：保留两个入口，但让昂贵那个**可选地**带上廉价参数
  （`refresh(timing?)`）—— 既消掉双重重绘，又不把快路径变慢。
- 命名上把成本写进去（`updateTiming` / `refreshStatus`），误用在 code review 时就刺眼。

### 双来源不变量（流式 + 落盘）

0.2.x 把实时流与持久日志拆成两个来源。**落盘日志不得被当作 delta 源**：
若两边都发，每个 token 双发；若只依赖日志，助手文本全丢。
落盘侧只贡献工具生命周期，实时侧只贡献文本/推理增量。

### cordis patch 的 `disabled: !!js` 求值时机

条件行表达式在 **loader audit** 阶段求值 —— 早于任何 patch row 的 `apply` / `provide`。
该时刻可用的只有 **host 级事实**（`cmdlineArgs` / `profileContext` / `appExit`，
由 `provideCmdline` 在 boot 前写入）；任何 row 提供的服务都不可见，
且 cordis proxy 对未注入服务的属性访问**直接 throw**（`?.` 也救不了，拦截在 proxy trap）。

- 正解：判据落 host 级事实，如 `ctx.get('cmdlineArgs').get().includes('--tui')`；
  需要 row 内 config 时用 `?? 兜底` 形式（config 求值在 inject 之后，两者时机不同）。
- 反例：`ctx.neekoStartup.tui`（属性访问 throw）→ `ctx.neekoStartup?.tui`
  （同样 throw，`?.` 不绕过 proxy trap）→ `ctx.get('neekoStartup')?.tui`
  （服务未 provide，get 返回 undefined）。
- 复杂表达式用 IIFE 单行包裹；**多行会破坏 YAML 解析**（`!!js` 标量内不能换行），
  且 JS 字符串里的 `\n` 也会破坏 YAML —— 需要调试输出时用逗号拼接多段。

### 校验边界不一致 = 合法输入炸运行时（配置/主题/插件目录）

> 适用范围：`packages/**`（Node 库侧）。同类形态在 Rust 侧对应「schema 宽松 + 消费处 unwrap」。

**任何「loader 宽松、consumer 严格」的组合都是定时炸弹**：校验器（JSON schema /
`coerce*` / 配置解析）允许缺字段而渲染/执行路径把缺字段当编程错误 throw，则一个
**通过校验的合法输入**能把整个 UI 打死。`dsh-neeko` 的主题 loader 就是这样：
接受只含 `accent` 的主题文件，而 `Theme.fg()` 对缺失 token 抛错 —— 用户合法文件
→ 首次 repaint 抛异常。

- 正解：在**解析出口**把稀疏输入叠到完整底版（`{...base, ...input}` 逐 key），
  让「缺失」在校验层就被填满；消费处保留编程错误断言（那是内部约定）。
- 反例：消费处逐点上 `?? 默认`，或在 `fg` 里静默回落 —— 前者漏一个 token 就炸，
  后者把真正的编程错误也吞了。
- 判据：为「最小合法输入」写一条「全字段可消费不抛」的测试（本仓
  `overlays a partial document … every token resolves`）；它必须能在「取消叠底板」
  的变异下变红。

### 第三方行为假设必须先探针实测，再写代码

> 适用范围：`packages/**`（依赖第三方库的适配层）。典型受害面：配置校验、格式化、
> 输入匹配。

**「覆盖用户输入」的代码是最危险的地方**：它是唯一一处「用户的错」会变成「程序的错」
的边界。三条实测出来的坑，全部来自同一个动作 —— 用类型/注释推断第三方行为：

| 假设（看起来对） | 实测 | 后果 |
| --- | --- | --- |
| `matchesKey` 遇到非法 key id 会抛错或忽略该键 | 解析失败返回 `false`，**永不匹配** | 覆盖型配置里一个错字**让键彻底消失**（退出键死了，TUI 无法退出） |
| `formatKeyText` 只大写首段 | 它大写**每一段**（`Ctrl+Shift+P`） | 同一个键在自己表格里与 pi 表格两种拼写 |
| `JSON.parse` 对 BOM 宽容 | 直接抛 → fail-open 分支把**整份文件**吞掉 | 用户配置全废，且无任何提示 |

- 正解：**先写 3 行探针**（`node -e` / 一条临时 spec）打印真实返回值，再决定校验形状。
  第三方模块的 `dist/*.js` 是唯一权威，`.d.ts` 只描述形状不描述行为。
- 反例：「覆盖 = 替换，所以用户写什么就是什么」—— 替换语义下，非法输入不是「无效」，
  而是「把原值删掉」。校验必须在**安装/生效边界**做，而不是在读取边界：
  读取边界只能判断类型，无法判断「能否匹配」。
- 判据：为每个「能被用户错误输入覆盖」的字段写一条「非法值不摧毁原行为」的测试；
  变异（去掉校验）必须变红。本仓 `rejects a key id that can never match, keeping the default`。
- 连带：**fail-open 的沉默要有对照**。同一个包内两个同类 loader（主题/键位）
  必须共享同一条清洗规则（本仓 BOM 由 `stripBom` 与 `keymap` 各实现一次 ——
  统一后一条测试同时守住两处）。

### 快照 vs 活目录（宿主注入的可变目录）

第三方组件把「传入数组」快照进构造函数时，**惰性 getter 只是幻觉**：

```ts
// API 看起来是活的 …
listHostCommands: () => readRegistry()
// … 但 buildCommands() 在构造时立即求值成数组，之后再也不读
```

插件在宿主运行中注册的命令因此永远进不了菜单，且**没有任何报错**。

- 正解：把目录读取放在**每次请求的边界**（本仓 `LiveSlashProvider` 每次
  `getSuggestions` 重建内部 provider；pi-tui 的 `applyCompletion` 不读命令表，
  所以重建无状态代价）。
- 反例：为「性能」缓存内部 provider —— 这就是 bug 本身。
- 判据：测试写「先取一次菜单 → 改目录 → 再取」，变异（加缓存）必须变红。
- 例外：确实异步且昂贵的目录（本仓 skills 需 `await`）允许启动快照，
  但必须在类型/注释上把 snapshot 语义写清楚，不能让调用方以为是活的。

---

### 终端 UI：模态面板占「槽位」，不用浮层定位（pi-tui）

给输入区做的替换面板（模型选择、会话切换……）**必须替换输入组件所在的槽位**，
不要用 `showOverlay` 定位：

```ts
// 反例：anchor 相对整个终端算坐标，面板会飘到别处
tui.showOverlay(panel, { anchor: 'bottom-center', width: '100%' })

// 正解：放进 editor 原本的槽位（transcript 之后、status bar 之前）
tui.removeChild(editor)
tui.addChild(panel)
```

判据：面板渲染后 `tui.children` 里**不应同时存在** editor 与 panel，且
status bar 仍是最后一个子节点。

两个必踩的坑：

- **`addChild` 是 `push`，不幂等。** 反复开关面板会把底部组件叠成多份；
  追加前必须把「之后还要在末尾」的组件先摘掉再装回。
- **`setFocus(panel 内部输入框)` 会废掉自己的按键分发。** pi-tui 把按键直接
  路由给 focused component（`tui.js` 的 `focusedComponent.handleInput`），
  外部 `addInputListener` 收不到 —— 表现为「过滤完全没反应」。面板要么自己
  分发按键（不设焦点），要么把所有逻辑做成聚焦组件内部的行为。

### 列表过滤用 `fuzzyFilter`，不要用 `SelectList.setFilter`

`SelectList.setFilter` 是 `value.startsWith(query)` 的**前缀**匹配。模型 id 这类
值（`group/auto-step-5-preview`）用前缀匹配几乎必然「搜不到」：

```ts
import { fuzzyFilter } from '@earendil-works/pi-tui'
const matched = fuzzyFilter(rows, query, (item) => item.value)
```

`fuzzyFilter` 按字符顺序匹配并按分数排序（`step5` 命中中间的 `-step-5-`，
`wbds` 命中 `workbuddy-ai/deepseek-…`）。`SelectList` 没有 `setItems`，把
运行时的 `items` 换成 matched 集合后 `setFilter('')` 重置视图。

另：`SelectList` 主列默认 clamp 到 **32 列**（`DEFAULT_PRIMARY_COLUMN_WIDTH`），
会把 `workbuddy-ai/deepseek-v4.1-flash` 这类 33 字符的 id 截断且**不报错**。
传 `layout.maxPrimaryColumnWidth` 放宽。

---

### 双渲染器：切换后所有重绘必须走「活跃渲染器」

pi-tui 有两个渲染器，主屏保 scrollback 但**不捕获鼠标**，alt 屏有自己的视口/选中/复制。
全屏切换后**主屏已 `stop()`**，任何写死 `this.tui.requestRender()` 的调用都落空：

```ts
// 反例：全屏下重绘请求打到已停止的主屏，只有 alt 屏因别的原因重绘时才连带刷新
this.tui.requestRender()

// 正解：单一访问器
private get activeTui(): TUI { return this.fullscreen?.screen ?? this.tui }
```

判据：全屏下流式内容必须**逐帧增长**，不能「等答案结束才出现」。

**更隐蔽的一层**：`Editor` 在构造函数里**存住**了传进去的 `tui`（用于
`requestRender()` 和 `terminal.rows`），没有任何 setter 能替换。全屏后它仍向主屏
发重绘 —— autocomplete 菜单会算出结果但**永不显示**（表现为「`/` 没反应」）。
正解是传一个**代理**，把这两个成员转发给 `activeTui`。

### `submit()` 必须先清空编辑器，再分发

pi-tui 的 `isSlashMenuAllowed()` 要求 `cursorLine === 0`，`isAtStartOfMessage()` 还要求
光标前为空。清理写在某个分支 `return` 之后 = 该分支永远不清：

```ts
// 反例：普通消息分支 return 在前，编辑器残留 "hello"
if (action.kind === 'prompt') { onSubmit(text); return }
editor.setText('')

// 正解
editor.setText('')
if (action.kind === 'prompt') { onSubmit(text); return }
```

症状：**首次 `/` 出菜单，提交一次消息后再 `/` 不出，要再敲一个字符才行**。
判据：测试写「提交普通消息 → 立刻打 `/` → 菜单打开」，变异（把清空移回分支后）必须变红。

### 重绘成本：行缓存 + 不自调度

两条独立的性能契约，缺一条就会「卡」：

1. **行级缓存**。每次 flush 全量 `renderRow` + 重建容器，600 行约 30 ms，
   且随会话线性增长。用「行对象身份 + 内容长度 + 展开态 + 主题 + spinner 帧」
   做指纹，命中则复用组件（实测 900 行降到 1 ms）。
2. **flush 不许自我调度**。`flush()` 末尾调 `this.requestRender()` 会重新排程
   50 ms 定时器 → **空闲时也每 50 ms 全量重排一次，永不停止**。改成只调
   `activeTui.requestRender()`。

判据：测试写「空闲 300 ms 内终端输出字节数不变」，变异（恢复自调度）必须变红。

### 折叠是默认态，`boundary: 0` 才是全展开

`isExpanded(row, {})`（未传 boundary）必须返回 **false**。省略 boundary 表示
「用默认」，不是「全展开」—— 把两者混同会让 app 层漏传参数时静默全展开。

---

## 代码风格

### 注释风格 —— 中文为主

分段标题使用中文：

```rust
// 项目管理命令
// 终端命令 - 使用 Tauri Events 实现双向通信
// Git 命令
// 持久化命令
```

分段分隔符使用 ASCII 框线：

```rust
// ─── WSL Git 命令 (Windows only) ──────────────────────────────────────────────
// ─── SSH Git 命令 ────────────────────────────────────────────────────────────
```

内联注释以中文为主：

```rust
// 为新项目启动文件监听
// 800ms 去抖，保存时往往触发多次写事件
```

错误消息和日志字符串使用英文：

```rust
"Project not found"
"WSL is only supported on Windows"
```

### 模块可见性

- **所有模块为私有**（`mod name;` 不带 `pub`）
- **模型结构体字段为 `pub`**（模型类型现在按域放在 `*/types.rs` / `common/types.rs` / `core/project.rs`，没有 `state.rs`）
- **Manager 结构体字段为私有**
- **Manager 方法为 `pub`**（需要跨模块访问的）
- **辅助函数为私有**

**Phase B 合规状态**：以下 4 个域已将 `pub mod services` 改为 `mod services`，满足"所有模块为私有"规则：

| 域 | `mod.rs` 可见性 | 外部访问方式 |
|----|----------------|-------------|
| `agent/` | `mod services` | `pub use manager::AgentManager` 间接暴露 |
| `connection/` | `mod services` | `pub use commands::*; pub use types::*` 间接暴露 |
| `terminal/` | `mod services` | `pub mod commands; pub mod remote` 间接暴露 |
| `task/` | `mod services` | `pub use services::*` 显式 re-export |

如果 services 函数需要对外可见，使用 `pub use services::*` 显式 re-export（如 `task/mod.rs`），而非直接公开子模块。

### `#[allow(dead_code)]`

用于仅为 RAII drop 语义而存在的字段：

```rust
#[allow(dead_code)]
debouncer: RecommendedDebouncer,  // 保持存活以便 drop 时清理
```

---

## 平台特定代码

### 条件编译模式

```rust
#[cfg(target_os = "windows")]
#[tauri::command]
fn create_wsl_terminal_session(
    distro: String,
    path: String,
    // ...
) -> Result<TerminalSession, String> {
    // Windows 实现
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
fn create_wsl_terminal_session(
    distro: String,
    path: String,
    // ...
) -> Result<TerminalSession, String> {
    Err("WSL is only supported on Windows".into())
}
```

### 平台特定工具函数

```rust
// 在 Windows 上隐藏控制台窗口
#[cfg(target_os = "windows")]
fn no_window_cmd(program: &str) -> Command {
    use std::os::windows::process::CommandExt;
    let mut cmd = Command::new(program);
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

#[cfg(not(target_os = "windows"))]
fn no_window_cmd(program: &str) -> Command {
    Command::new(program)
}
```

### Unix 特定的 PTY 配置

```rust
#[cfg(unix)]
{
    // 禁用回显以防止 IME 双重显示
    use libc::{tcgetattr, tcsetattr, ECHO, TCSANOW};
    // ...
}
```

### 平台差异集中化（Platform Adapter 分层）—— 强制
> 适用：**所有平台专属代码**，含两类：
> 1. 多平台实现：同一接口需在 2 个及以上平台（macOS/Linux/Windows）分别实现；
> 2. 单平台专属：仅 macOS / 仅 Windows / 仅 Linux 生效的代码（含 macOS-only 菜单）。
> 目标：把「每个平台必须有实现」从约定变为**编译期强制**——缺一个平台 impl，`mod.rs` 的 `pub use` 在本机直接报错，而非换平台构建才暴露。

**反模式**：
- 在单个函数体内用 `#[cfg]` 块堆叠多平台实现（如 `browser/devtools.rs`、`file/commands.rs`、`lsp/session/utils.rs`、`terminal/process_reaper.rs` 的历史写法）。遗漏某平台时当前平台编译不报错，只有换平台构建才暴露。
- 单平台专属代码内联在通用文件且平台专属 import 未门控（`app_menu.rs` 历史写法：`#[cfg(target_os = "macos")]` 函数 + 顶层未门控 `use tauri::menu::PredefinedMenuItem`）。未门控的平台专属 import 在非目标平台触发 `unused_imports`，被 clippy `-D warnings` 升级为编译错误，2026-08 曾致 Linux/Windows CI 全红。

**正确模式**：按「主题优先、平台次之」抽到 `src-tauri/src/platform/<theme>/`：

```rust
// platform/reveal/mod.rs —— 统一接口 + cfg 选择（编译期强制完整性）
#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
pub use macos::*;

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "linux")]
pub use linux::*;

#[cfg(target_os = "windows")]
mod windows;
#[cfg(target_os = "windows")]
pub use windows::*;

/// 统一接口（对外只暴露这一个签名）
pub fn build_reveal_command(path: &Path) -> Option<Command>;
```

**单平台专属主题**（仅 macOS / 仅 Windows / 仅 Linux 生效）同样抽入 `platform/<theme>/`，非目标平台在独立 stub 文件提供**同签名默认实现**（返回 `Ok(None)` / no-op），`mod.rs` 保持纯声明，业务代码无条件调用：

```rust
// platform/menu/mod.rs —— 单平台专属主题（macOS-only Edit 菜单）
#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
pub use macos::*;

#[cfg(not(target_os = "macos"))]
mod default;
#[cfg(not(target_os = "macos"))]
pub use default::*;
```

```rust
// platform/menu/macos.rs —— 平台专属实现
// 平台专属 import（如 `use tauri::menu::PredefinedMenuItem`）只允许出现在此文件，
// 结构上杜绝其他平台的 unused_imports
pub fn build_edit_submenu(
    handle: &tauri::AppHandle,
) -> tauri::Result<Option<tauri::menu::Submenu<tauri::Wry>>> {
    // ...
}
```

```rust
// platform/menu/default.rs —— 非目标平台默认 stub（与 macOS 实现同签名）
// 必须为 `const fn`：clippy `missing_const_for_fn` 在 `-D warnings` 下强制，
// 且本文件在 macOS 本地不编译，仅 CI 平台矩阵能验证（不可见失败域）
pub const fn build_edit_submenu(
    _handle: &tauri::AppHandle,
) -> tauri::Result<Option<tauri::menu::Submenu<tauri::Wry>>> {
    Ok(None)
}
```

- **`const fn` stub 的参数不得带析构**：`String` / `Vec` / `PathBuf` / `Arc` 等在函数作用域末端
  需要跑 `Drop`，而 const fn 不能求值析构 → 非目标平台报 `E0493: destructor of ... cannot be
  evaluated at compile-time`。因为「必须 const」与「本地不编译」两条同时成立，这类签名在 mac
  上 `cargo check`/`clippy` 全绿、CI 矩阵一编译即红（2026-10-13 实测：
  `platform/system_notify/default.rs` 收 `String` 参数）。**门面签名优先借用入参**（`&str` /
  `&Path`），owned 化留在真正需要 `'static` 的那条平台腿内部做。
- 每个主题一个目录，目录内每平台一个实现文件（`macos.rs` / `linux.rs` / `windows.rs` / `unix.rs`）。
- `mod` 声明与 `pub use` **必须同时 cfg 门控**：非活动平台的模块不编译，避免 `dead_code` 警告（clippy `-D warnings` 会拦截）。各平台实现由 CI 三平台矩阵分别编译验证。
- **平台专属 import 只允许出现在专属实现文件内**（如 `macos.rs` 的 `use tauri::menu::PredefinedMenuItem`）；`mod.rs` 门面与业务代码禁止引入任何平台专属 import，否则非目标平台触发 `unused_imports`。
- **平台专属「类型」与 import 同等对待**：`std::os::fd::RawFd` / `std::os::unix::…` /
  `std::os::windows::…` 这类路径在通用文件或 `default.rs` 里出现，就是**目标平台直接编译失败**
  （`error[E0432]: unresolved import`，2026-12 实测：`terminal/services.rs` 的签名里写了
  `Option<std::os::fd::RawFd>`、`platform/foreground/default.rs` 顶层 `use std::os::fd::RawFd`，
  Linux/macOS 全绿、Windows 三处报错）。`#[cfg_attr(not(unix), allow(unused_variables))]`
  **不是修法**：它只压警告，类型照样解析失败，而且把平台差异写进了通用文件。
  正确形状 = **平台数据用不透明类型收进适配器**：`platform/<theme>/unix.rs` 定义
  `ProbeTarget`（含 fd 等平台字段）+ 构造器接受通用类型（如 `&dyn portable_pty::MasterPty`），
  `default.rs` 给**同签名**的空类型（构造恒 `None`）；通用层只表达「有没有目标」
  （`Option<ProbeTarget>`），零 `#[cfg]`、零 `std::os`。
  **机器判据：`check_platform_type_leaks`** —— 对每个 `std::os::{fd,unix,windows}` 引用求
  「该行存活平台（模块挂载门控 ∩ 所在 `#[cfg]`）」是否被「该路径可用平台」包含：

  | 写法 | 存活平台 | 结论 |
  | --- | --- | --- |
  | 通用文件里无门控的 `std::os::fd` | linux+macos+windows | ❌ |
  | `#[cfg(unix)]` 函数里的 `std::os::fd` | linux+macos | ✅ |
  | `#[cfg(windows)]` 函数里的 `std::os::unix` | windows | ❌（集合不相交） |
  | `platform/x/unix.rs`（挂载 `#[cfg(unix)]`）里的 fd | linux+macos | ✅ |
  | `platform/x/default.rs`（挂载 `#[cfg(not(unix))]`）里的 `std::os::fd` | windows | ❌（2026-12 的事故形态） |
  | 父模块 `#[cfg(windows)] mod job_object;` 里的 `std::os::windows` | windows | ✅（spec 的平台专属独立模块豁免） |
- 业务代码只依赖 `platform::<theme>::` 统一接口，删除原函数体内的 `#[cfg]` 块。
- 单平台专属主题（macOS-only / Windows-only / Linux-only）同样适用本模式：非目标平台在独立 stub 文件（如 `default.rs`）提供同签名默认实现（返回 `Ok(None)` / no-op），`mod.rs` 保持纯声明，业务代码无条件调用。
- 非目标平台默认 stub **必须声明为 `const fn`**（体为纯 `Ok(None)` / no-op 的常量函数），否则 clippy `missing_const_for_fn` 在 `-D warnings` 下拦截 CI；stub 文件在开发机（macOS）本地不编译，属不可见失败域，由 CI 平台矩阵兜底。
- **上面那条不是无条件的：带析构的 owned 参数不可能 `const fn`**。若 stub 的签名必须收
  `Box<dyn Fn…>` / `String` / `Vec` / `Arc` 这类参数（典型：回调注册、句柄句柄转移），
  `const fn` 在函数作用域末端要跑 `Drop` → 非目标平台直接报 `E0493`。此时 stub 用普通
  `fn` **是正确写法**，且 clippy `missing_const_for_fn` 不会误报（它能判定该签名不可能为 const）。
  实测案例：`platform/system_notify/default.rs::set_click_handler`（2026-10-17，`ClickHandler
  = Box<dyn Fn(&str) + Send + Sync>`）。判断顺序：先看参数是否带析构，再决定 `const` 与否；
  两种情形下「在 stub 里留一行注释说明为什么不是 const」都是必须的，下一个人否则会照着本
  条把它改回 `const fn` 并在 CI 三平台矩阵红。
- 平台差异是**编译期确定**的，坚持编译期 cfg + 每平台文件，**不**用运行期 `Box<dyn Trait>`（与「有限策略集用 Enum+match」原则一致：平台差异不是运行期策略）。
- 纯移动迁移：不改变平台逻辑实现，仅移动位置、统一接口。
- 行为正确性由 CI 三平台矩阵（`.github/workflows/ci.yml` 的 `backend-check`/`backend-test`）兜底；本约定只保证「每个平台有实现且能编译」。

**边界**（豁免场景必须同时遵守「import 跟随 cfg」纪律：平台专属 import 必须与其使用点同 cfg 门控，禁止未门控的平台专属 import）：
- 平台专属独立模块（如 `job_object`、`wsl`）——整个模块本身就是平台隔离，等效于 `platform/<theme>/`，无需二次抽取；
- 简单 shell 选择策略——实现仅一行分支且无平台专属 import 时，允许 `#[cfg]` 分支；
- **命令执行 facade 的基础设施豁免（仅这两类，且文件内必须注释说明原因）**：
  - `platform/host_path/*` 的 PATH 引导探测——运行在 `exec_env::init_host_user_path` 之前，不能依赖尚未初始化完成的 `core::exec`；
  - `platform/process_spawn/*` 的 OS 进程原语（进程组 / 树杀 `kill_process_tree`）——同步、fire-and-forget，位于 async executor 之下，走 facade 会形成循环依赖。

  除此之外业务代码一律走统一命令接口（见 `command-guidelines.md`）。
- 其余一律抽入 `platform/<theme>/`。**历史豁免撤销**：macOS 菜单（`app_menu.rs`）原豁免理由「与 Tauri Menu API 深度绑定」不成立——Tauri Menu API 全平台可用，仅 `PredefinedMenuItem` 角色语义为 macOS 专属，恰是平台适配器最佳适用场景，已于 2026-08 迁入 `platform/menu/` 作为正例。

### 应用级通知核心域（`notification/`）—— 业务无关核心 + 业务投影

通知是**跨业务的旁路设施**（不是 agent 专属），其域边界由护栏 `check_notification_core_direction`
强制：核心域（`notification/{types,policy,center,dispatch}.rs`）**禁止 import 任何业务域**
（`agent` / `git` / `terminal` / …，含 `app` 组合根）。判据与护栏 selftest 见 `tools/guards/checks/`。

**分层（依赖方向单向，无环）**：

```text
业务域投影 ──→ notification 核心域 ──→ platform::system_notify
（agent/chat/notify.rs、   （types/policy/center/   （macOS UN 后端 +
 agent/hooks/ingest/       dispatch：纯函数裁决）   插件跨平台回退）
 report.rs）
```

**核心域零业务分支（红线 15 哲学：差异落数据，不落代码）** —— 业务身份只作为**数据**进入核心域：
- `SourceRef{domain, instance_id, origin_label, group_label}` —— 来源身份（`domain`/`origin_label`
  只作文案数据，核心域不对它做 `if domain == "agent"` 之类判断）；
- `event_key` —— 事件语义键（业务域自己维护与前端事件清单的同步）；
- `topic` → `subtitle` —— 会话主题（信号内容，非来源标识；截断由核心域统一负责）。

**新业务域接入通知 = 只在自己域内写投影 + 调核心门面，核心域零改动**。可扩展性钉子
`policy.rs::unknown_future_domain_flows_through_core`（一个非 agent 的 "git" 信号走同一裁决管线
得到正确草稿）钉死这条契约；接入方（agent 两个信号源）落地后核心域 diff 仍为零即自证。

**两个设置开关的分工**（勿合并）：`NotificationSettings.cli_hooks`（核心域）= **主开关**
「用户是否同意装 hook」；`agentHookSources`（agent 域 config）= **逐 CLI 覆盖**。
业务身份（CLI 名字）必须归业务域 —— 写进核心域会让核心域出现 CLI 分支。

**Agent 通知只有系统通知一个出口**（`enabled` / `suppress_when_focused` 两个开关）：

| 字段 | 作用面 | 默认 | 关掉后的行为 |
|------|--------|------|--------------|
| `enabled` | 整条通知链（裁决入口） | 开 | 完全不通知 |
| `suppress_when_focused` | 焦点抑制（不看的人被打扰） | 开 | 前台看着也发 |

**明确不存在的通道：Agent 事件的应用内镜像**。曾经有过一个 `in_app` 开关把 Agent 通知
也抄一份进 status-bar 铃铛/列表/toast，**已按需求删除**（2026-10-17）。删除理由值得记住：

1. status-bar 通知中心服务的是**应用自身的操作反馈**（`useNotify` / 保存失败 / LSP 异常等
   40 处调用，直写 `notificationStore`），那是个会攼到 100 条的无读列表；
   把 Agent 的「看一眼就过去」事件塞进去，两边都变差。
2. 两个通道对本就没法共存成一个开关：系统通知是给**没在看的人**的（因此有焦点抑制），
   应用内通知只在**正在看时**才有意义 —— 绑在一起就会出现「开了开关但最需要它的场景看不到」。
3. 删掉 `in_app` 后，App 自身的反馈链一行未改 —— 这正是「两条通道零交叠」的证据。

推论：`dispatch.rs` 不再 emit 任何前端载荷（`NOTIFICATION_DELIVERED_EVENT` 与
前端 `NotificationDraft` 镜像已一并删除）。**新增一个前端通知通道前先问：它服务的是
Agent 事件还是 App 自身反馈？** 前者只该走系统通知。

**点击回流的两条通道**（同一个前端路由表 `reflow.ts`，不得各造一套）：

| 平台 | 机制 | 深链载体 |
|------|------|----------|
| Windows / Linux | 插件 `show_tracked` → JS `onAction` | `extra.deepLink`（`EXTRA_DEEP_LINK_KEY`） |
| macOS | `UNUserNotificationCenterDelegate::didReceiveNotificationResponse` | `userInfo.deepLink`（同键名）→ `notification-refocus` 事件 |

macOS 走后端直写 UN，插件那套 `extra` + `onAction` **完全不经手** —— 缺 `didReceive`
就等于「点系统通知只能把应用带到前台，定位不到会话」，且编译/运行都不报错。
三端键名同值由 `macos.rs::user_info_key_matches_dispatcher_and_frontend` 与
`dispatch.rs::deep_link_extra_key_matches_frontend_mirror` 钉住。`didReceive` 的
选择器真实存在由 `delegate_implements_did_receive_selector`（ObjC 运行时查询）钉住。

---

## 禁止模式

### 1. 在 I/O 操作上使用 `.unwrap()`

```rust
// 错误
let content = fs::read_to_string(path).unwrap();

// 正确
let content = fs::read_to_string(path).context("Failed to read")?;
```

例外：

**A. 内部锁 (`Mutex`) 上的 `.unwrap()` 已逐步迁移**

Phase 4 已将大部分 production `.lock().unwrap()` 替换为以下两种模式：

```rust
// 模式一：锁中毒视为不可恢复（推荐用于内部锁，逻辑不可达）
let sessions = self.sessions.lock().expect("infallible: sessions lock");

// 模式二：优雅处理（用于命令边界，返回 AppError）
let sessions = state
    .project_manager
    .lock()
    .map_err(|e| anyhow::anyhow!("Lock poisoned: {}", e))?;
```

**B. 测试代码中的 `.unwrap()` 可接受**

测试中 `.unwrap()` 保持原样，不做替换。

### 2. 阻塞 tokio 运行时

```rust
// 错误 —— 异步上下文中的阻塞调用
async fn my_command() -> Result<(), String> {
    std::thread::sleep(Duration::from_secs(5));  // 阻塞运行时！
}

// 正确 —— 使用 OS 线程执行阻塞工作
std::thread::spawn(move || {
    std::thread::sleep(Duration::from_secs(5));
});
```

### 3. 公开模块

```rust
// 错误
pub mod terminal;

// 正确 —— 所有模块为私有
mod terminal;
```

### 4. Glob 导入（state 除外）

```rust
// 错误
use terminal::*;

// 正确 —— 显式导入
use terminal::TerminalManager;

// 例外 —— state 类型使用 glob 导入
use state::*;
```

### 5. `if let` 嵌套超过 3 层

连续 3 层及以上 `if let` / `if let ... else if` 必须拍平为单个 `match`——嵌套链的分支归属靠缩进记忆，`match` 让穷尽性在编译期可见。

反向同样成立：只有 1-2 个 happy path 的解构优先用 `if let`，**禁止**为凑格式写出带 `_ => {}` 占位的 `match`——空臂会把未来的新 variant 静默吞掉，正好抵消穷尽性检查。

（原 AGENTS.md 审查红线 7，2026-09-25 迁入本文件；规则索引仍保留在 `src-tauri/AGENTS.md`。）

### 6. 用「宽判据兜底层」掩盖未触达目标的测试

**形状**：某层用一个范围判据（`is_client_error() || is_server_error()`、`Err(_) => ok`、
`_ => default`）把一整类结果归一化，测试于是断言那个归一化后的值 —— 输入错了也照样绿。

**2026-10-17 实例**（`server/engine.rs` 归一化层，事故全过程已记入
`.trellis/spec/backend/agent-hooks-domain.md`「Tests Required」段）：

```rust
let router = Router::new().route("/boom", get(boom_handler));  // GET 路由
let (status, _) = request(port, "/boom", Some(TOKEN)).await;     // ← 默认发 POST
assert_eq!(status, 204);   // 405 被归一化成 204 → 通过，但 panic 路径从未执行
```

四条用例（panic×2 / timeout / 门拒绝）用 POST 打 GET 路由，恒 405，被归一化吞成 204，
**整个开发周期一直假绿**。收窄判据后它们立刻转红，暴露 AC4 里两条承重路径实际无覆盖。

两条判据：

1. **测试必须自证「打到了目标」**。断言目标行为的同时，反证一条**必然不同**的输入
   （上面的 `panic_path_really_reaches_the_handler`：GET→204 且 POST→405）。
   若找不到这样的反证输入，说明该用例与另一路径不可区分 —— 它测的是实现细节而非契约。
2. **归一化/兜底的范围必须是显式枚举，不是范围匹配**。范围越宽，能吸纳的错误输入越多。
   「所有 4xx/5xx」听起来周全，实则为一切失误准备了出口。

> 与非禁止项「设计合理的兜底」的界线：兜底本身不是问题（fail-open、`unwrap_or_default` 都合法）。
> 问题只在于**兜底判据的范围宽到足以吸纳测试的自身失误**，且没有任何一条测试能区分
> 「兜底正确工作」与「输入根本没走到目标」。

---

## 必需模式

### 1. 线程必须命名

所有派生的线程必须有描述性名称：

```rust
std::thread::Builder::new()
    .name(format!("pty-reader-{}", &id[..8]))
    .spawn(move || { ... })
    .ok();
```

### 2. 子进程优雅关闭

```rust
// Unix：SIGTERM -> 等待 3 秒 -> SIGKILL
// Windows：等待 3 秒 -> TerminateProcess
fn graceful_kill(child: &mut Box<dyn Child + Send + Sync>) { ... }
```

### 3. 会话关闭时清理事件监听

销毁会话时注销 Tauri 事件监听器：

```rust
app_handle.unlisten(input_listener_id);
```

### 4. 新结构体字段添加 `#[serde(default)]`

始终为新字段添加，以确保与已有持久化数据的向后兼容。

### 5. `mod.rs` 仅保留模块声明

模块根文件 `mod.rs`（或 `name.rs`）不包含业务逻辑，只做模块声明：

```rust
// theme/mod.rs —— 正确
pub mod common;
pub mod opencode;
pub mod pi;
pub mod service;

// task/mod.rs —— 正确
pub mod commands;
pub mod services;

pub use services::*;  // 可选：方便 commands.rs 直接调用 services 函数
```

业务逻辑下沉到子模块（`services.rs`、`types.rs`、`manager.rs` 等）。
新代码统一使用 **`services.rs`**（复数），`service.rs`（单数）是遗留命名方式，仅 `theme/` 域保留。

### 6. 有限策略集使用 Enum 而非 Trait Object

当策略集已知且固定（≤ 5 种），使用 Enum + match 代替 `Box<dyn Trait>`：

```rust
// 正确：Enum 策略模式（零额外依赖，无虚函数调用）
pub enum ThemeStrategy {
    OpenCode,
    Pi,
}
impl ThemeStrategy {
    pub fn all() -> Vec<Self> { vec![Self::OpenCode, Self::Pi] }
    pub fn sync_local(&self, path: &str, theme: &str) -> Result<()> {
        match self {
            Self::OpenCode => opencode::write_project_tui_config(path, theme),
            Self::Pi => pi::write_project_pi_settings(path, theme),
        }
    }
}

// 优势：无需 #[async_trait]，编译期 dispatch，新增 variant 所有 match 必须处理
```

### 7. 文件监听器必须忽略构建产物目录

`common/file/watcher.rs` 的 `should_ignore_path` 是项目级约定，新增多端通用产物目录时必须同步扩展。已在 ignore 列表：`.git`、`node_modules`、`target`、`.DS_Store`（原有）；`dist`、`build`、`.next`、`out`、`coverage`（2026-08-07 因 build 风暴新增）。

**为什么**：`pnpm tauri build` / `pnpm run build` 期间这些目录在秒级产生数千个 Create/Modify 事件，notify watcher 全量转发会**放大**（不导致）`git-changed` 监听侧的竞态——陈旧 store 覆盖的概率与事件风暴成正比。ignore 是减载，不是治本；治本在调用方的 generation 守卫（见 `frontend/state-management.md` 场景 2026-08-07）。

**新增约定**：每加一个项目根或 monorepo 包的构建产物目录名，先查 `should_ignore_path`，再加；不要让 watcher 转发构建产物事件。

---

## 构建与 CI

### 本地开发

```bash
cargo check            # 快速类型检查
cargo clippy           # Clippy lint 检查
cargo fmt --check      # 格式检查
cargo build            # Debug 构建
pnpm tauri dev         # 完整开发环境（前端 + 后端）
```

**macOS 开发态走 dev .app 包装**（`src-tauri/.cargo/config.toml` 的 target runner →
`src-tauri/scripts/macos-dev-bundle.sh`）：`cargo run` 的产物先被包进 adhoc 签名的
`target/dev-bundle/NeekoDev.app` 再执行。原因：`UNUserNotificationCenter` 要求进程有 bundle
身份，裸二进制调用它直接 abort（`bundleProxyForCurrentProcess is nil`）；而回退路径
（插件的 `NSUserNotificationCenter` 底座）在 macOS 26+ 已静默失效 —— 不包装 = 开发态拿不到
任何系统通知。验证：`NEEKO_DEV_BUNDLE_TRACE=1 pnpm tauri dev` 可见
`[dev-bundle] exec …/NeekoDev.app/Contents/MacOS/neeko`；脚本 fail-open，包装失败时打 warn
并裸执行（只是无系统通知，应用内通知不受影响）。逐项实测与最小充分条件见脚本头注释。

**前台横幅必须挂 `UNUserNotificationCenterDelegate`**（2026-10-13 实测，usernoted 日志为证）：
`willPresentNotification` 缺席时系统对前台应用的呈现选项退化为**空集** —— 通知被收下、写进
通知中心，但不弹横幅，且**编译/运行都不报错**：

| 场景 | usernoted 记录 |
|------|----------------|
| 无 delegate + 应用不在前台 | `Presenting … as banner (["badge","sound","alert"])` |
| 无 delegate + 应用在前台 | `Presenting … as banner ([])` ← 静默丢失 |
| 有 delegate + 应用在前台 | `Presenting … as banner (["sound","list","banner"])` |

Neeko 是常驻前台的应用，故 `platform/system_notify/macos.rs` 的 `NotificationDelegate` 不可删；
回归守卫在 `macos.rs` 的 `tests` 模块（断言呈现掩码非空且含 `Banner`、委托确实实现该选择器）。
诊断命令：`log show --last 5m --predicate 'process == "usernoted"' --style compact | grep -i neeko`。

**系统通知授权按 bundleIdentifier 归集、按代码签名身份判真伪**（2026-10-16 实测，故障形态 =
「昨天还好今天没通知」）：`UNUserNotificationCenter` 报 `UNErrorDomain Code=1 (not allowed)`
时，整条投递链（坐标发现 → ingest → token → envelope → policy → dispatch → UN）**全部正确**，
断点只在身份不被信任。两个必须记住的机制：

1. **adhoc 签名不写证书，身份随内容派生** —— 同一个 `.app` 被重装 / 覆盖后身份即变，授权随之失效。
   要让「同一个应用」在多次构建、dev/生产两种形态下共享同一份授权，必须有**一个稳定的身份**。
   最小充分条件是 `.app` + `Info.plist(CFBundleIdentifier)` + 有效 codesign + `lsregister` 注册，
   「有效」从不要求 Developer ID —— 一张自签名代码签名证书即可（免费，无需 Apple Developer 账号）。
2. **重装会抹掉签名** —— 覆盖 `/Applications/Neeko.app` 会连带删掉 `_CodeSignature`，故每次重装或
   `tauri build` 产出新 app 后必须重签：
   `NEEKO_CODESIGN_IDENTITY="<钥匙串里的身份名>" scripts/macos-sign.sh <app路径>`。
   走 `pnpm release` 时 `release.mjs` 已自动带上这步。

**重签后必须重启进程**：只重签不够 —— 运行中的进程仍持旧签名（`_CodeSignature` 变了但已加载的身份
没变），继续 `not granted`；重启后立刻恢复。实测 4/4 `UN accepted` 且跨两次重启仍有效，
**不需要** `sudo tccutil reset`（该命令本身也在受限环境跑不通）。

**身份缺失或漂移时不得静默降级**：`scripts/macos-sign.sh` 未设 `NEEKO_CODESIGN_IDENTITY` 时
`exit 1`（不静默 adhoc）、身份名拼错时列出现有身份供比对；`macos-dev-bundle.sh` 只有 adhoc 可用时
打 warn。**签名不写进 `tauri.conf.json`**：`bundle.macOS.signingIdentity` 只接受字面字符串、
不支持环境变量展开，写死会让所有没建这张证书的机器（含 CI runner 与新克隆开发机）在
`tauri build` 直接失败。

**已知可观测性缺口（未实施）**：签名丢失时没有任何机制提醒，故障形态仍是静默的 ——
日志里只有一行 `UNErrorDomain error 1`。建议的启动自检：进程启动时若发现自己是 adhoc
（`codesign -dv` 无 `Authority`），往 `neeko.log` 打一条明确 warn，把静默复发变成可发现的。
诊断取证（四步，全部可复现）：手工 POST 合法上报 → 得 204 + 看日志；`grep -a "UN accepted"
~/.neeko/neeko.log*` 对比历史最后成功时间；`codesign -dv <app>` 看 `Signature` / `TeamIdentifier`；
`lsregister -dump | grep com.neeko.desktop` 看同 bundle id 的身份竞争者（重装多次会累积多份）。

### 质量门禁脚本

```bash
pnpm lint:rust                  # cargo fmt --check + clippy（后端静态检查单点）
pnpm test:rust                  # cargo test（lib + integration）
pnpm test:rust:coverage         # cargo llvm-cov + 行覆盖率地板（CI 的 backend-coverage job）
pnpm lint                       # 全部静态检查：lint:fe + lint:rust + 全部护栏（tools/guards）
pnpm guards list                # 当前护栏清单 + 各自 stage / scope / 关联红线
pnpm guards run --stage local   # 只跑护栏
```

护栏清单的唯一事实源是 `tools/guards/checks/` 目录本身（放一个模块即完成注册，
不需要改 package.json / CI / lefthook），因此**本文件不复制清单** —— 逐条列出必然滞后
（这里曾长期写着「3 个 Python 护栏」而实际有 6 条）。

**频次：这些命令都不是「每轮」要跑的。** 开发循环一律用 `pnpm check:quick`（已含上面整组
静态检查 + 护栏），**收尾跑一次**即可；不要在上面再叠加 `pnpm lint` / `pnpm test:rust` /
`pnpm test` —— 它们不是更细的检查，只是把同一批工作重做一遍（额外付出 cargo 启动与冷缓存代价）。
例外：TDD 红绿反馈可跑**单个**测试（`cargo test <name>`）。

- `check_platform_imports.py`：扫描 `src-tauri/src/**/*.rs`，判据 = **平台 cfg 独占消费者**：无平台门控的 `use` 引入名 / `let` 绑定名，若存在一个平台（linux/macos/windows）使其全部使用点都被编译掉则报错。含 `#[cfg(test)]` 模块内的定义（测试不再是免检区），成对门控（unix + windows 各消费一次）不误报；判不了的条件（`feature` 等）与函数参数、`for` 绑定一律放行（宁可少报）。本地单平台 `clippy` 无法发现这类 `unused_imports` / `unused_variables`，靠此护栏在 macOS 本机提前暴露，需与 CI 三平台矩阵互补。
- `check_platform_cfg_placement.py`：扫描 `src-tauri/src/**/*.rs`，判据 = **门控粒度 ≥ 作用域粒度**（结构约束）：测试域内平台 `#[cfg]` 只允许附着 item 声明（`fn`/`mod`/`use`/`struct`/`enum`/`impl`/`trait`/`const`/`static`/`type`/`macro_rules`），附着于语句 / 裸块 / 断言 / match arm / 字段 init 即违规 —— 这是 `unused_*` 与平台断言静默消失的共同结构条件。与 `check_platform_imports` 互补：本护栏是**位置判据**（可完备、零误报），后者是**消费者分析**（语义近似、作兜底）。存量迁移期用 `ledger/platform_test_cfg.json` ratchet（按文件 × `{stmt, block}` 只许减小，台账由模块 docstring 的命令生成）；清零后删除台账即进入**零容忍**。生产域（含派生门控：match arm / 字段 init 镜像 cfg-gated 变体/字段）不在其判据内 —— 需类型平台中立化，属 L1 课题。

### `[lints.clippy]` 配置说明

`Cargo.toml` 中的 lint 分三级：

| 级别 | 含义 | 示例 |
|------|------|------|
| `"deny"` | 编译错误，必须修复 | `cast_possible_truncation = "deny"` |
| `"warn"` | 警告，建议修复 | `missing_docs = "warn"` |
| 未设置 | 使用 clippy 默认 | - |

部分 deny 级别的 lint（如 `cast_possible_truncation`、`wildcard_imports`）在现有代码中存在大量违反，当前使用 `#[allow(...)]` 逐处豁免。新代码应避免引入新违规。

#### `unwrap_used` / `expect_used` 治理状态

两者都在 `Cargo.toml` 的 `[lints.clippy]` 段声明为 **`deny`**：生产码在任何构建里都不允许
`.unwrap()` / `.expect()`（由常规门禁的 clippy 构建保证 —— 它不带 `cfg(test)`，因此看不到测试码）。

| 来源 | 级别 | 说明 |
|------|------|------|
| `Cargo.toml [lints.clippy]` | `deny` | **生产码的唯一强制点**（`unwrap_used` + `expect_used`） |
| `src/lib.rs` 的 `#![cfg_attr(test, allow(...))]` | `allow`（仅 test 构建） | 测试断言天然需要 expect/unwrap；显式豁免使 `cargo clippy --all-targets` 可用（见 gate `lint_rust_all_targets`） |
| `tests/unit.rs` 顶部同名属性 | `allow`（同一口径） | 集成测试是**独立 crate**，`#![deny]` 与豁免都要各自声明 |
| 状态 | ✅ | 生产码新代码不得引入 `.unwrap()`；测试码可用，但确属有意行为时才就地 `#[allow]` + 理由 |

必须用 `allow` 而非 `warn`：源码里的 `warn` 挡不住命令行 `-D warnings`（2026-10-11 实测）。

注意：`missing_docs` 是 rustc lint，必须放在 `[lints.rust]` 而非 `[lints.clippy]` 段。

### `#![deny(...)]` 属性

在 `src-tauri/src/lib.rs` 顶部声明的 deny 属性（与 `Cargo.toml [lints.clippy]` 的 deny 互补，两者**都**生效）：

```rust
#![deny(
    clippy::dbg_macro,
    clippy::todo,
    clippy::print_stdout,
    clippy::wildcard_imports,
    unused_must_use
)]
// 测试码豁免：生产码仍由 Cargo.toml 的 deny 保证（见上表）
#![cfg_attr(test, allow(clippy::expect_used, clippy::unwrap_used))]
```

未能纳入 deny 的 lints（当前保留为 `warn`）：
- `missing_docs`：代码库中大量公开项缺少文档，需要一次专门的文档冲刺才能升为 deny。
- `rust_2018_idioms`：`elided_lifetimes_in_paths` 子 lint 在当前代码库中触发约 46 次，需要单独清理。

### 惯用法：宏内的 `#[allow]` 必须放在函数级别

```rust
// 错误 —— #[allow] 在 params! 宏内不生效
tx.execute(query,
    #[allow(clippy::cast_possible_truncation)]
    params![i as i32, id],
)?;

// 正确 —— 放在函数上
#[allow(clippy::cast_possible_truncation)]
pub fn reorder(&self, ids: &[String]) -> Result<()> {
    tx.execute(query, params![i as i32, id])?;
}
```

### CI 流水线（`.github/workflows/ci.yml`）

在 push/PR 到 `main` 时运行：
- `cargo check`（Windows、macOS、Linux 三平台矩阵，平台编译问题专用）
- `pnpm lint:rust:all-targets` + `pnpm test:rust`（三平台矩阵；与本地 local / push 档同一条命令）
- `pnpm test:rust:coverage`（`backend-coverage`，仅 ubuntu、仅当 PR 动了 `src-tauri/**` 或
  `package.json`；job 常驻而重活条件化，避免 required check 被 skip 卡住合并）
- `pnpm guards run --stage ci`（`ubuntu-latest` 上跑全部护栏；本地 `pnpm lint` 跑 `--stage local`，
  两边集合由护栏自己的 `stages` 声明决定，不再各写一份清单）

### 发布构建

```bash
pnpm tauri build       # 生产环境构建，包含打包
```

---

## 测试

使用 Rust 内置测试框架。详见[单元测试指南](../unit-test/index.md)。

- 单元测试放在同一文件中：`#[cfg(test)] mod tests { ... }`
- 使用 `tempfile` crate 进行文件系统/git 测试（真实临时目录，不是 mock）
- 直接测试 Manager，不测试 Tauri 命令包装层
- 集成测试放在 `src-tauri/tests/`
- 使用 `cargo test` 运行

---

## 依赖

关键依赖及其用途：

| Crate | 版本 | 用途 |
|-------|------|------|
| `tauri` | 2 | 应用框架 |
| `serde` + `serde_json` | 1.0 | 序列化 |
| `tokio` | 1（full） | 异步运行时（主要用于 SSH） |
| `anyhow` | 1.0 | 错误处理 |
| `git2` | 0.18 | Git 操作 |
| `portable-pty` | 0.8 | 跨平台 PTY |
| `russh` | 0.50.0-beta.7 | SSH 客户端 |
| `notify` | 6 | 文件系统监听 |
| `uuid` | 1.6 | ID 生成 |
| `chrono` | 0.4 | 时间戳 |
| `dirs` | 5.0 | 主目录解析 |
| `log` | 0.4 | 日志门面 |

---

## 架构原则（后端）

### 模块设计

1. **单一职责**：一个 Manager 只负责一个领域（Project / Agent / Terminal）。超过 500 行的 Manager 考虑拆分。
2. **模块私有**：所有子模块默认 `mod name;`（私有），通过 `pub use` 选择性暴露接口。
3. **接口隔离**：外部只看到需要的方法，内部实现细节完全隐藏。
4. **策略模式**：策略集已知且固定（≤5种），使用 `Enum + match` 代替 `Box<dyn Trait>`。

### 错误处理

1. **统一错误类型**：所有命令返回 `Result<T, AppError>`，禁止 `unwrap()` 和 `expect()`（测试除外）。
2. **错误链**：使用 `anyhow::Context` 添加上下文信息，便于排查。
3. **错误转换**：`.map_err(AppError::from)` 统一转换。

### 依赖方向

1. **单向依赖**（域内）：`commands.rs` → `services.rs` → `manager.rs` → 该域的 `types.rs`，禁止反向依赖。
2. **跨域访问**：通过 `pub use` re-export 暴露的类型，禁止直接引用其他域的内部模块。
3. **共享基础设施**：`common/` 提供错误、日志、运行时工具，所有域依赖 `common/`。

---

## TDD 要求（后端）

### 开发流程

1. **定义接口**：先写 `pub` 方法签名和返回类型。
2. **编写测试**：覆盖正常路径 + 边界情况 + 错误处理。
3. **确认失败**：`cargo test` 确认红色。
4. **实现功能**：写最少代码让测试通过。
5. **重构优化**：消除重复，保持测试绿色。

### 测试规范

- 测试模块：`#[cfg(test)] mod tests { ... }`，与源文件同目录
- 纯函数：直接调用 + 断言
- Manager 逻辑：使用 `tempfile` 创建真实临时目录
- 每个测试只验证一个行为
- 测试命名：`test_<行为>_<条件>_<预期结果>`

### 覆盖率要求

| 类型 | 最低要求 |
|------|---------|
| 纯函数（parse / format / validate） | 100% |
| Manager 核心逻辑 | 核心路径 100% |
| 错误处理 | 所有错误分支 |
| 序列化（serde） | 往返测试 |

上表是**评审判据**（人工/评审看的是「这条路径有没有测」）；另有一条**可测量的回退地板**：
`pnpm test:rust:coverage`（cargo-llvm-cov）以 `--fail-under-lines` 钉住整仓行覆盖率，由 CI 的
`backend-coverage` job 判定。

首测口径（2026-09-30）：lines **61.75%** / regions 64.29% / functions 57.89%，地板取 **60**
（留 1.75pt，与前端全局地板同理）—— 只防回退，不是目标值。整仓数字被 `theme/*`、多数
`*/commands.rs`（薄命令层，需 Tauri 运行时）拉低，所以**不要**用它衡量单个模块的质量。
新增未测试代码把地板打穿时，正解是补测试，而不是下调地板。

### 构建产物的 files 白名单与 chunk 拆分

bundler（tsdown/rolldown）会把多入口共享的模块拆成 hash 命名的 chunk
（如 `dsh-adapter-YLehbx72.js`）。若 `package.json` 的 `files` 是**逐文件白名单**，
chunk 不在其中 → 包安装后 `import` 直接炸（`Cannot find module`），且只在
**消费方加载时**暴露。二选一：

- `files` 收整个目录（`"lib"`）—— 简单，但可能带入非预期产物；
- bundler 关 chunk 拆分（`splitting: false`）—— 发布面扁平可预测，多入口小包推荐。

判据：发包前 `npm pack --dry-run` 检查产物完整性；或消费方真机 import 一次。
