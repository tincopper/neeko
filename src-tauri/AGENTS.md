# Neeko 后端（`src-tauri/`）开发规则

> **根文件硬指令：改 `src-tauri/**` 前必须读本文件**（工具不保证自动注入）。跨栈规则在仓库根
> `AGENTS.md`；前端规则在 `src/AGENTS.md`；红线编号与根文件索引一一对应。机制细节与事故记录在
> `.trellis/spec/backend/`，本文只保留祈使句与判据。

## 模块布局

`src-tauri/src/` 按域分模块，每个域 = `commands.rs`（或 `commands/`）+ `services.rs` / `manager.rs` + `mod.rs`：

`main.rs`（入口）· `lib.rs`（模块聚合 + `neeko_invoke_handler!`）· `app/`（组合根：Builder 组装 · 启动序列 ·
关闭协议）· `app_state.rs`（`AppStateWrapper`）· `common/`（error / logger / executor / utils…）·
`core/`（exec / runtime / project）· `platform/`（平台适配器集中层）；其余按域分目录，清单以
`ls src-tauri/src` 为准。完整树状与职责：`docs/ARCHITECTURE.md`、`.trellis/spec/backend/directory-structure.md`。

## 主链路

`main.rs` → `neeko_lib::run` → `app/boot.rs` 启动序列：初始化日志与 PATH → 注入 `LibraryStore` 与
`AppStateWrapper` → setup 阶段恢复 session（`session::boot`）、接线 LSP（`lsp::boot`）、加载并迁移自定义 agent
（`agent::boot`）、补齐默认 Tag Group（`library::boot`）→ 注册命令处理器。
**每个域在启动期只暴露一个 `boot` 入口**（`session` / `agent` / `library` / `lsp` 四域对称），组合根只负责
顺序与失败策略。命令注册单一事实源是 `lib.rs` 的 `neeko_invoke_handler!`，`app/boot.rs` 固定调用
`.invoke_handler(crate::neeko_invoke_handler!())`。

## 架构要点（终端 / SSH / 持久化 / Git 仓库单元）

- **PTY 会话在组件卸载时保持存活**（DOM detach/reattach），不要把进程生命周期绑到 React 挂载周期。
- **终端缓存 key**：唯一实现处是前端 `src/features/terminal/components/terminalCache.ts` 与
  `terminalTabCleanup.ts`，**以代码为准**，勿在文档维护副本。
- **SSH IO**（`terminal/remote.rs`）：`channel.make_writer()` 分离读写，`tokio::select!` 三路并发 ——
  input `input_rx` → writer；resize `resize_rx` → `channel.window_change()`；output `channel.wait()` →
  emit `terminal-output-{id}`。事件名受红线 5 约束。
- **持久化**：`~/.neeko/sessions.json`（项目、WSL、SSH、宽度、Worktree 状态）与 `~/.neeko/config.json`
  （字体、Diff 模式、Shell、IDE/Agent 覆盖）。
- **Git status 的身份是「仓库单元」而不是 project**：一个 project = 1 + N 个单元（linked worktree 的
  HEAD / index / workdir 各自独立），身份、快照槽、watcher 资源、写后 poke 一律按 `WorkspaceRef` 定址
  （前端对应 `WorkspaceKey`）。契约全文 `.trellis/spec/backend/git-domain.md` §12；护栏
  `check_workspace_identity`。

## Rust 命令层约定

1. 命令函数使用 `#[tauri::command]`
2. 返回类型统一为 `Result<T, AppError>`（thiserror 枚举，变体见 `common/error.rs`）
3. 错误转换使用 `.map_err(AppError::from)`
4. 状态注入使用 `State<AppStateWrapper>`；异步命令优先 `State<'_, AppStateWrapper>`

新增命令：域文件实现（返回 `Result<T, AppError>`）→ 域 `mod.rs` 聚合导出 → 命令路径加入
`neeko_invoke_handler!` → 补测试并跑回归。

## 错误与并发

1. manager 中共享状态使用 Mutex 或内部并发容器
2. 避免跨 await 持有锁
3. 平台特定逻辑通过 `cfg` 分支处理（受红线 10 约束，必须落在 `platform/`）
4. WSL 命令使用 `cfg!(target_os = "windows")` 门控

## 审查红线（后端专属）

> 违反即为 Block 级。跨栈红线不在此列 —— 落点见根 `AGENTS.md` 红线表的「全文位置」列。

**1. 统一命令执行接口（Local/WSL/SSH）** —— 命令执行只走 `crate::core::exec` facade（`run` / `spawn` /
`spawn_with` / `collect` / `command_exists`）或 `crate::common::executor`（`ExecTarget` + `create_executor`），
按项目环境分发（`ProjectEnvironment::to_exec_target()`、`common/git/transport.rs::exec_target()`）。业务代码
禁止直接用 `std::process::Command` / `tokio::process::Command`；`common/utils/command` 仅存纯工具函数与
「已有 SSH channel」场景的 `ssh::exec`。基础设施豁免只有两类，且文件内必须注释说明原因 —— 清单见
`.trellis/spec/backend/quality-guidelines.md`「平台差异集中化 · 边界」。

`CREATE_NO_WINDOW` 由 `platform::process_spawn::apply_child_flags` 统一附加（`LocalExecutor` 已内置），迁移
旧代码时不必手工补；同步桥（`collect_blocking` 等）的线程语义见
`.trellis/spec/backend/concurrency-guidelines.md`「`core::exec` 的同步桥语义」。

**2. 跨平台 shell 选择** —— Local 路径必须按平台选 shell：Windows `cmd /c`、Unix `sh -c`（参照
`terminal/mod.rs` 的 task-command 分支）。禁止在 `ExecTarget::Local` 路径硬编码 `sh -c` / `bash -lc`。

**3. 阻塞 I/O 隔离** —— 异步 Command 中禁止直接调用 `std::fs::*`、`std::process::Command` 与 portable-pty
阻塞读写，必须包进 `tokio::task::spawn_blocking`（参照 `core/exec.rs`、`lsp/manager.rs`）。

**6. Command 层保持极薄** —— `#[tauri::command]` 只做参数接收 + 校验 + 调度 manager/service，禁止平铺
Git / SSH / PTY 核心逻辑。委派写法与判据见 `.trellis/spec/backend/command-guidelines.md`「命令边界的两条硬约束」。

**7. `if let` 嵌套不超过 3 层** —— 连续 ≥3 层 `if let` / `if let else if` 必须拍平成单个 `match`；反之
1-2 条 happy path 优先 `if let`，禁止写带 `_ => {}` 占位的 `match`。样例见
`.trellis/spec/backend/quality-guidelines.md`「禁止模式 5」。

**8. 路径安全校验** —— 前端传入的路径（IDE 路径、项目 Root、文件操作路径）在 Rust 端消费前必须
`canonicalize()`，严防路径穿越；`capabilities` 禁止 `fs:allow-all` / `shell:allow-all`
（见 `.trellis/spec/security/allowlist.md`）。

**9. `mod.rs` 保持极薄** —— `mod.rs`（或同名根文件）只允许 `mod` 声明与 `pub use` re-export；业务 `fn`、
`impl` 块、结构体字段实现必须抽到同级独立文件（`services.rs` / `manager.rs` / `types.rs`）。

**10. 平台代码规范化（Platform Adapter）** —— 跨平台差异与单平台专属代码（macOS / Windows / Linux-only）
必须抽入 `src-tauri/src/platform/<theme>/`：`mod.rs` 用 `#[cfg]` 门控 + `pub use`（保持纯声明），非目标
平台给同签名默认 stub（`Ok(None)` / no-op，**必须为 `const fn`** 以满足 clippy `missing_const_for_fn`），
业务代码无条件调用统一接口。禁止在通用文件（`commands.rs` / `manager.rs` / 根级模块）平铺 `#[cfg]` 块或
保留未门控的平台专属 import（clippy `-D warnings` 会把 `unused_imports` 升级为 CI 错误）。完整模式与豁免
撤销见 `.trellis/spec/backend/quality-guidelines.md`「平台差异集中化」。

**测试域**（`#[cfg(test)]` 域内，含外部 `tests.rs` 与 `#[cfg(all(test, …))]` item）：只允许 **item 级**门控 ——
整测试按平台维度上移测试名，item 级 gated `const` / fixture 每平台一条真实腿（无腿平台给同签名 stub）；
**禁止**把 `#[cfg]` 挂在函数体内的语句 / 裸块 / 断言 / match arm / 字段 init 上。判据
`check_platform_cfg_placement`、`check_platform_type_leaks`。

**11. 换行边界（Line-Ending Boundary）** —— 「git 归一化视图」（blob / diff / status，统一 LF，**确定**）
与「工作区物化字节」（由平台 + git 配置决定，**不确定**）是两回事。

- **生产**：禁止向 git 调用注入 `-c core.autocrlf=...` 或改变用户仓库换行语义；工作区字节按不透明平台数据
  处理，解析走 `.lines()` 等 CRLF 兼容路径。
- **测试**：禁止对工作区换行做字节级断言（`read_to_string` + `assert_eq!` 在 Windows CI 必挂）。测试仓库
  必须用确定性 builder（`tests/unit/support.rs::TestRepo`、`operations.rs::init_repo`：仓库级
  `core.autocrlf=false` + `.gitattributes * -text`）；必须断言字节时走行尾无关比较
  （`support::assert_content_eq` / `assert_worktree_eq`）或优先在归一化视图断言。护栏
  `check_worktree_byte_assertions`；细则 `.trellis/spec/unit-test/backend-testing.md`。
- **嵌入资产**（`include_str!` 的 hook 模板 / 跨端常量）：必须在 `.gitattributes` 钉 `text eol=lf`，否则
  Windows 上 `autocrlf=true` 的 checkout 落 CRLF，跨行断言本地绿、CI 红；断言侧仍做 `\r\n` → `\n`
  归一化。机器判据 `check_embedded_asset_eol`。

**13. 测试夹具路径平台无关** —— 进入 `Path` / `PathBuf` 语义或路径敏感 API（`is_absolute()`、
`canonicalize()`、存在性判定）的路径字面量，**禁止硬编码 POSIX 绝对路径**（`/opt/…`、`/home/…`、
`/tmp/…`）：Windows 上无盘符前缀 `is_absolute()` 恒 false，本地绿而 Windows CI 红。一律由 `tempdir()` 推导
平台绝对路径；「平台绝对、不必存在」的路径用 `common::testing::abs_fixture`。纯字符串语义（JSON 载荷、
URL query、转义拼接、平台无关断言）不受限。无静态判据（合法命中过多），由 **AI 审查 diff 内夹具路径字面量**
与 CI 的 Windows `cargo test` 兜底。

**15. 语言差异必须落在插件数据** —— LSP 的语言差异（会话根范围、检测压制、调优开关、安装方式、能力
声明）一律作为 `LspPlugin` 字段声明，**禁止**在通用模块（`lsp/session/*`、`manager.rs`、`profile.rs`、
`plugin/registry.rs`、`plugin_manager.rs`）写 `language_id == "xxx"`、语言白名单或按语言 `if` / `match`。

改通用模块需要知道「这是哪种语言」时，先问「这条知识能不能作为插件字段携带」。字段清单、消费点与护栏
测试见 `.trellis/spec/backend/lsp-domain.md`「语言差异必须落在插件数据」。

**16. 资源稀缺不得进数据契约** —— 资源预算（并发数、监听数、流数、条目数）只允许影响**调度顺序**
（先算谁、算多勤），**禁止**影响**可观测集合**（能不能显示）。任何「至多 N 个 X」的不变量，若 X 是某个
UI 契约的主体，必须写成「至多 N 个**热** X，其余惰性可读」。

判据：出现「先挂载才能读」或「释放即作废数据」的结构即违规。事故与修法见
`.trellis/spec/backend/git-domain.md` §12；机器判据 `check_workspace_identity.py`（挂载入口唯一性）与
`tools/guards/ledger/invariants.json` 的 `mount-entry-singularity`。
