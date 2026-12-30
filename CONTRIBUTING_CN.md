# 参与 Neeko 贡献指南

感谢你对 **Neeko** 的关注与贡献 —— 一个基于 Tauri 2.0 + React 18 的桌面应用，用于统一管理多项目 AI Agent 会话（本地 / WSL / SSH 三端）。

本文档说明如何搭建开发环境、遵循的代码规范、自动执行的质量门，以及如何让你的改动被合并。

> English version: [CONTRIBUTING.md](./CONTRIBUTING.md)

---

## 目录

- [开发环境](#开发环境)
- [快速开始](#快速开始)
- [常用命令](#常用命令)
- [项目结构](#项目结构)
- [代码规范](#代码规范)
- [测试驱动开发（TDD）](#测试驱动开发tdd)
- [提交信息规范](#提交信息规范)
- [质量门（Quality Gates）](#质量门quality-gates)
- [测试要求](#测试要求)
- [分支与 Pull Request](#分支与-pull-request)
- [文档](#文档)
- [发布流程](#发布流程)

---

## 开发环境

| 工具 | 版本 |
| --- | --- |
| Node.js | `>=24` |
| pnpm | `11.25.0` |
| Rust | edition 2021（stable） |
| Tauri | 2.0 |

> 具体版本以 `package.json` 的 `engines` / `packageManager` 字段为准，此处仅为快照。

请先按平台安装 Tauri 的系统依赖：

- **macOS**：Xcode Command Line Tools（`xcode-select --install`）
- **Linux**：WebKitGTK / GTK / AppIndicator / librsvg / patchelf
- **Windows**：Microsoft C++ Build Tools + WebView2

详见 [Tauri 前置依赖指南](https://v2.tauri.app/start/prerequisites/)。

## 快速开始

```bash
pnpm install          # 安装前端依赖
pnpm tauri dev        # 启动开发模式（前端端口 1420）
```

## 常用命令

| 命令 | 用途 |
| --- | --- |
| `pnpm tauri dev` | 运行开发模式 |
| `pnpm tauri build` | 构建发布版本 |
| `pnpm lint` | 全部静态检查：进程内判据 + `lint:fe` + `lint:rust`（不含测试） |
| `pnpm lint:fe` | 前端静态检查（ESLint + `tsc --noEmit`）—— `lint_fe` gate 的 argv |
| `pnpm lint:rust` | Rust 静态检查（`cargo fmt --check` + `clippy -D warnings`） |
| `pnpm lint:fix` | 写回修复：`cargo fmt`（Rust）+ ESLint `--fix`（前端） |
| `pnpm type-check` | 仅 TypeScript 类型检查 |
| `pnpm test` | 全部测试门禁：`test:fe` + `test:rust` |
| `pnpm test:fe` | 运行一次前端测试（监听用 `test:fe:watch`） |
| `pnpm test:fe:coverage` | 带覆盖率跑前端测试 —— 会执行 `vitest.config.ts` 里的地板 |
| `pnpm test:rust` | 运行 Rust 测试 |
| `pnpm test:rust:coverage` | 带覆盖率跑 Rust 测试 —— 执行 `package.json` 里的 `--fail-under-lines` |
| `pnpm test:coverage` | 两套覆盖率门禁 |
| `pnpm check` | 本地全量：`lint` + 全部测试门禁（单次框架调用） |
| `pnpm release <version>` | 升级版本、生成 changelog、打 tag（见[发布流程](#发布流程)） |

前端覆盖率是 **CI 门禁、不是 push 门禁**：本地 hook 守住延迟预算，`frontend-test` job 跑
`pnpm test:fe:coverage`，地板下滑会在 CI 失败。改动带 per-file pin 的文件时，本地也跑一遍同一条命令。

Rust 覆盖率是 **manual 门禁**：`pnpm test:rust:coverage` 会执行 `package.json` 里的
`--fail-under-lines`（Rust 地板只有 ~1.75pt 余量），但**刻意不接进 CI** —— 它需要整棵依赖树的
llvm-cov 插桩重建（本地实测 130s / 5.3GB 独立 target dir），且是已记录的间歇红来源（同代码本地绿、
CI 红，差异只来自线程调度与核数）。新增未测试的 Rust 代码时手动跑它；要放回 CI，必须先解决成本与稳定性。

## 项目结构

目录树与模块职责的**单一事实源**是各侧的 `AGENTS.md`，本文不复述（维护副本必然漂移）：

- 前端（Feature-Based）：`src/AGENTS.md`「模块布局」
- 后端（Domain-Driven）：`src-tauri/AGENTS.md`「模块布局」
- 全栈总览：`docs/ARCHITECTURE.md`

目录清单请用 `ls` / Glob 现取 —— 根 `AGENTS.md`「顶层目录」已把这条定为元规则。

## 代码规范

规范的**单一事实源**是仓库根的 [`AGENTS.md`](./AGENTS.md)：15 条「审查红线」由护栏
`check_agents_md_size.py` 校验「正文落点唯一 + 完整」，红线表是机读台账。本文只给落点索引：

| 主题 | 权威落点 |
| --- | --- |
| 架构原则（高内聚低耦合 / 依赖倒置 / OCP / DRY-KISS-YAGNI） | `AGENTS.md`「架构基本原则」 |
| 15 条审查红线（违反即 Block，编号可被 spec / 代码注释引用） | `AGENTS.md` 红线表（编号 → 摘要 → 落点） |
| 前端导入/导出防火墙 | `src/AGENTS.md`「模块导入/导出规范」 |
| 前端状态管理、React 性能 | `src/AGENTS.md`「前端架构约定」 |
| 后端命令层、错误与并发 | `src-tauri/AGENTS.md`「Rust 命令层约定」「错误与并发」 |

> 2026-09-25 前本文逐条复述了上述条文，已证明会漂移（当时副本里的 `pnpm lint` 描述、前端
> 目录树都是错的），故改为落点索引。新增规范请改落点文件，不要再往本文加副本。

## 测试驱动开发（TDD）

红 → 绿 → 重构的流程、分层覆盖率基线（纯函数 / Rust manager / Hooks / 组件）与硬约束
（无测试不许合入、测试独立且单个 < 100ms）见 [`AGENTS.md`](./AGENTS.md)「TDD 开发模式」
—— 那是单一事实源，本文不复述。

本仓库所有新功能与 Bug 修复都必须遵循该流程；Bug 修复从复现该 Bug 的回归测试开始。

## 提交信息规范

遵循 **Conventional Commits 1.0.0**，由 commitlint 强制校验：

```text
<type>(<scope>): <subject>

<body>

<footer>
```

### 允许的类型

`feat`、`fix`、`refactor`、`chore`、`docs`、`style`、`perf`、`test`、
`build`、`ci`、`revert`、`wip`

- **feat** —— 新功能
- **fix** —— Bug 修复
- **refactor** —— 代码重构（非修 Bug、非新功能）
- **chore** —— 维护（依赖、配置等）
- **docs** —— 仅文档
- **style** —— 格式调整（无逻辑变更）
- **perf** —— 性能优化
- **test** —— 新增/修改测试
- **build** / **ci** —— 构建系统 / CI 变更
- **revert** —— 回滚提交
- **wip** —— 进行中（临时）

### 规则

- **Scope** 可选但鼓励（如 `feat(search): ...`）。
- **Subject** 简短（≤ 50 字符）、祈使句、结尾无标点。
- **语言：提交信息（subject / body / footer）一律英文**。中文留在代码注释、spec 文档与
  journal 里，不进 commit message。commitlint 无法校验这一条，属评审项。
- 复杂改动使用 **Body**：说明"为什么改"和"怎么改"。
- 破坏性变更在 type 后加 `!`，并以 `BREAKING CHANGE:` 页脚标注。
- 关联 Issue 写在页脚（如 `Closes #123`）。

### 示例

```text
feat(search): add find-in-files content search panel

Add a full-text search panel (Ctrl+Shift+F) that works across local,
WSL and SSH projects.
```

```text
fix(file): refresh expanded dir caches on file move/delete
```

保持提交**原子化**：把不相干的改动拆分为多个独立提交。

## 质量门（Quality Gates）

[lefthook](https://github.com/evilmartians/lefthook) 会在提交时自动执行。
Hooks 通过 `pnpm prepare`（或 `pnpm lefthook install`）安装。
**Hook 清单以 `lefthook.yml` 为准**，且每个 hook 只做**一次框架调用** —— 哪些门禁在哪个场合
跑只声明在 `tools/guards/ledger/gates.json`，绝不在 `lefthook.yml` 里重抄一份：

| Hook | 触发条件 | 执行内容 |
| --- | --- | --- |
| `pre-commit` | 每次提交 | `pnpm guards run --stage commit --staged` |
| `commit-msg` | 每次提交 | `pnpm commitlint` |
| `pre-push` | 每次推送 | `pnpm guards run --stage push --changed {push_files} --jobs 3` |

单元测试都只在 push 档跑（commit 保持静态门，暖缓存 ~10s）。跳过不再来自手写 glob，
而是各门禁自报的 `scopes` —— 能改变某条门禁结论的文件，都由该门禁自己的声明覆盖。

### 新增一条护栏

护栏清单**就是** `tools/guards/checks/` 目录 —— 放一个模块即完成注册，
`package.json` / `ci.yml` / `lefthook.yml` 一处都不用改（此前正是「三份手抄清单」让本地与
CI 的门禁集悄悄漂移）。模块只导出两样东西：

```python
GUARD = Guard(id="check_my_rule", title="…", scopes=("src/**/*.ts",),
              stages=("local", "ci", "commit"), red_lines=(8,), fix_hint="…")

def check(ctx: Context) -> GuardResult: ...   # 只返回结论，不 print
```

框架统一兜住过去每条护栏各写一遍、且各自写歪的部分：

- **不许空转通过** —— `scanned == 0` 判为「护栏自身失效」（退出码 2）而非通过；
  仓库根由 marker 向上定位，全仓一处实现，不再出现 `parents[N]`；
- **强制配套单测** —— 必须有 `tests/test_<id>.py`，护栏单测先于任何结论执行；
- **退出码可区分** —— 0 通过 / 1 违规 / 2 护栏坏了，坏掉的工具无法伪装成「检查过了」；
  坏护栏还会额外打一条 CI `::warning::` —— 否则它只躺在默认折叠的日志块里，等于静默消失；
- **每条护栏都有时间预算**（`budget_ms`，默认 10s）—— 慢到没人愿意跑的门禁就是消失了
  的门禁，所以超时按「护栏坏了」报，而不是按「代码违规」。

`pnpm guards list` 打印当前注册表；`pnpm guards list --stage ci` 直接回答「CI 到底门禁哪几条」
（并把被排除的护栏点名 —— 本地与 CI 门禁集当初正是因为没有这样一条命令才漂移）；
`pnpm guards list <id>` 打印该护栏的台账明细。

**护栏与它的测试要一起 `git add`。** `lefthook run pre-commit` 跑的是**暂存区**那棵树：
只 add 了 `tests/test_check_x.py` 而 `core/…` 或 `checks/check_x.py` 还留在旧版本，
hook 就会拿新测试去跑旧框架 —— 报错看起来像代码 bug，实际是版本错配。

所有质量门通过前提交会被拦截。开 PR 前请在本地跑一遍**最小回归集** —— 定义见
[`AGENTS.md`](./AGENTS.md)「Development Commands」（单一事实源，此处不复述）。

### 新增一条 gate

**gate** 是「判据来自外部命令（`argv`）而非进程内函数」的护栏，声明在
`tools/guards/ledger/gates.json` 的一个对象里：`argv` / `kind`（lint|test）/ `stages` /
`ci_job`（当且仅当 `stages` 含 `ci`）/ `platforms` / `budget_ms` / `scopes`（展开形态，
不用 `{a,b}` 花括号）/ `fix_hint`。消费端**零改动**：`pnpm lint` / `test` / `check` /
`test:coverage`、`lefthook.yml` 与 CI guards job 全部按 stage/kind/形态选择。未知键在加载时
报错（拼错 `stage` 不许静默按默认值生效），且每条 gate 与 CI workflow / lefthook hook 的一致性
由 `check_gate_topology`（A1/A3）校验：声明在某个 CI job 跑、命令却不在该 job 的步骤里 = 失败，
而不是静默的空转。

## 测试要求

分层覆盖率基线见 [`AGENTS.md`](./AGENTS.md)「TDD 开发模式」；前端测试框架、目录约定与
mock 策略见 `src/AGENTS.md`「测试」。

本文只保留其它落点没有的一条：

- 涉及文件系统的 Rust 测试使用 `tempfile`，**严禁**写入真实的 `~/.neeko` 配置。

## 分支与 Pull Request

1. 从 `main` 创建分支（如 `feat/<short-name>` 或 `fix/<short-name>`）。
2. 按 TDD 实现，保持提交原子化且符合 Conventional 规范。
3. 本地跑通完整质量门（见[质量门](#质量门quality-gates)）。
4. 向 `main` 发起 PR，清晰描述改动内容与原因。
5. 保持 PR 聚焦单一关注点；大改动请拆分。

## 文档

- 行为变更时同步更新相关文档：
  - `AGENTS.md` —— 项目上下文与规范单一事实源
  - `docs/neeko-development-spec.md` —— 全栈架构规范
  - `docs/ARCHITECTURE.md` —— 架构总览
- 项目维护中英双语文档（`README.md` / `README_CN.md`、
  `CONTEXT.md` / `CONTEXT_CN.md`）。新增文档时建议同时提供中英两个版本。

## 发布流程

发布由 `pnpm release <version>`（`scripts/release.mjs`）驱动，它会：

1. 同步升级 `package.json`、`src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json`
   三处版本号，并用 `cargo metadata --offline` 刷新 `src-tauri/Cargo.lock` 里
   的 workspace 包版本（改 `Cargo.toml` 不会连带它）。
2. 用 `git-cliff`（配置在 `cliff.toml`）生成 `CHANGELOG.md`。
3. 提交 `release: v<version>` 并打 tag `v<version>`；若提交后工作树仍不干净
   （hook 在 `git add` 之后改写了文件，说明有文件漏进发布提交），**在打 tag 前**报错退出。

`check_version_consistency` 钉住同样这四处：版本字符串必须始终一致，手工改一处
无法蒙混成一个半同步的发布。

推送 tag 会触发 GitHub Actions 构建 Windows / macOS / Linux 三平台并发布
GitHub Release（含各平台安装包）。仅拥有推送权限的维护者执行发布。
