# Implement（父任务）：集成顺序与门禁

## 顺序

1. 子任务 1 `12-24-comment-translation-headless`：
   - `task.py start .trellis/tasks/12-24-comment-translation-headless`
   - 按子任务 `implement.md` 执行 TDD → 实现 → 自测（含 Rust `cargo test` 相关模块）→ `trellis-check` → 跑一次 `pnpm check:quick` → 同步 spec → 归档 + journal（bookkeeping 提交，代码留给用户审查提交）。
2. 子任务 2 `12-24-comment-translation-cursor`：
   - `task.py start .trellis/tasks/12-24-comment-translation-cursor`
   - 按子任务 `implement.md` 执行 Red（DOM/坐标断言）→ 修复 → Green + 变异验证 → `trellis-check` → 跑一次 `pnpm check:quick` → 同步 spec → 归档 + journal。
3. 父任务集成核对（核对父 `prd.md`「跨子任务验收标准」的自动化可验证项）→ 两个子任务全归档后归档父任务（`--skip-branch-validation`）。

## 验证命令

- Rust 定向：`cd src-tauri && cargo test agent::chat::translation agent::hooks conversation::adapters::opencode common::identity_env`（以及 `agent::chat::adapter` 相关回归）。
- 前端定向：`pnpm vitest run src/features/editor/translation src/features/editor/components/__tests__/TranslationView.test.tsx src/shared/__tests__/sessionsEventConstant.test.ts src/features/editor/comment/__tests__`。
- 收尾各跑一次：`pnpm check:quick`。

## 审查门禁

- 禁止绕过 `core::exec` 直接用 `std::process::Command` / `tokio::process::Command`（红线 1）；Local/WSL/SSH 不硬编码 `sh -c`（红线 2）。
- 禁止修改用户全局配置（不动 `~/.claude/settings.json` 的 hook 配置本身；只更新 Neeko 自家模板且经既有 `reconcile` 收敛，模板读 env 自行早退）。
- Claude 无会话模式**禁止默认加 `--bare`**（会禁用 OAuth/keychain 导致订阅用户 401）。
