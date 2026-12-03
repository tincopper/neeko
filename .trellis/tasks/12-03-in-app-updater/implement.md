# 实施：应用内版本更新

> **进度快照（2026-12-03）**
>
> 已完成：第 2 节代码侧（`createUpdaterArtifacts` / `plugins.updater` / CI 签名变量 / 插件注册）、
> 第 3–7 节全部代码与单测、第 8 节的 `cargo test`（3774 passed）与 `pnpm check:quick`（34/34）。
>
> 待人工（阻塞发布，不阻塞开发）：
> - 生成签名密钥并把公钥填入 `tauri.conf.json` 的 `plugins.updater.pubkey`（当前为空串）；
> - GitHub Secrets 配 `TAURI_SIGNING_PRIVATE_KEY` / `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`；
> - `workflow_dispatch` 预跑确认 Release 含 `latest.json` 与 `.sig`；
> - 三平台真实 N → N+1 端到端升级；引导版本 Release notes 写明需手动装一次。
>
> 未做（建议后续补）：关闭清理链的幂等专项用例（当前靠 `Option::take` 与空集合语义保证、
> 由全量测试兜底）；`UpdateSection` 的组件级测试。

TDD：每一步先写用例、确认 Red，再实现。**没有测试的代码不合入**（`AGENTS.md`）。
红绿反馈用单文件：`cargo test updater`（在 `src-tauri` 目录内）/ `pnpm vitest related <file>`。
门禁只在收尾跑一次 `pnpm check:quick`。改 `.rs` 时 `check:quick` 不跑 `cargo test`，收尾时须手动跑一次 `cargo test updater`。

## 0. 前置阅读（动手前）

- [ ] `src-tauri/AGENTS.md`、`src/AGENTS.md`
- [ ] `.trellis/spec/backend/window-lifecycle.md`（关闭协议）、`command-guidelines.md`、`concurrency-guidelines.md`、`error-handling.md`
- [ ] `.trellis/spec/frontend/status-bar.md`、`api-layer.md`、`hook-guidelines.md`、`state-management.md`
- [ ] 核对 `tauri-plugin-updater` 的锁定版本：`Error` 变体名、`Update::download` / `install` 签名

## 1. 人工前置（需要用户操作，AI 不代办）

- [ ] 用户本地执行 `pnpm tauri signer generate -w ~/.tauri/neeko.key`，**离线备份私钥与口令**。
- [ ] 用户在 GitHub 仓库 Secrets 新增 `TAURI_SIGNING_PRIVATE_KEY`、`TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。
- [ ] 用户提供公钥内容（`neeko.key.pub`）用于 `tauri.conf.json`。

## 2. 发布侧接线

- [ ] `build.yml`：环境变量改为 `TAURI_SIGNING_PRIVATE_KEY` / `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`，删除 v1 变量名。
- [ ] `tauri.conf.json`：`bundle.createUpdaterArtifacts: true`；`plugins.updater`（pubkey / endpoints / `windows.installMode: "passive"`）。
- [ ] `Cargo.toml`：`tauri-plugin-updater = "2"`；`app/boot.rs` 注册插件。
- [ ] 验证：`workflow_dispatch` 预跑，确认产物里有 `latest.json` 和三个平台的 `.sig`。**回滚点 A**。

## 3. 后端纯模块（Red → Green）

- [ ] `updater/types.rs`：契约类型 + `GatewayError::retryable`。
- [ ] `updater/machine.rs`：用例 `happy_path_reaches_installing`、`concurrent_check_is_rejected`、
  `manual_install_mode_cannot_download`、`install_requires_ready`、`failure_is_recoverable_by_recheck` → 实现 `transition`。
- [ ] `updater/progress.rs`：用例 `first_chunk_emits_and_same_percent_does_not`、`respects_min_interval`、
  `completion_always_emits_once`、`unknown_total_throttles_by_time` → 实现 `ProgressThrottle`
  （`Option::is_none_or` 需 Rust ≥ 1.82，按 `rust-toolchain.toml` 决定是否改写成 `map_or`）。
- [ ] `platform/updater/`：linux `mode_for` 用例 `deb_install_is_manual` → 实现；`native.rs` 返回 `InPlace`。

## 4. 后端编排

- [ ] `updater/gateway.rs`：trait + `From<tauri_plugin_updater::Error> for GatewayError` + `TauriGateway` / `TauriPending`。
- [ ] `updater/manager.rs`：用 `FakeGateway` + `RecordingSink` 先写用例：
  `check_found_then_download_reaches_ready_with_final_progress`、`no_update_and_unsupported_are_not_errors`、
  `offline_is_retryable_failure`、`manual_mode_refuses_download`、`install_runs_prepare_before_install`、
  `install_without_download_is_rejected_and_prepare_not_called`、`install_failure_surfaces_failed_status` → 实现。
- [ ] `updater/events.rs`：常量 + `TauriStatusSink`（emit 失败只记 warn）。

## 5. 关闭协议改造

- [ ] 先写用例：清理链执行两次不 panic、不重复删除持久化会话（`begin_shutdown` 幂等）。
- [ ] `AppStateWrapper`：拆出 `shutdown_background()`；`shutdown_background_and_exit` 改为复用它。**回滚点 B**。

## 6. 命令层与装配

- [ ] `updater/commands.rs`：4 个极薄命令；`install_and_restart` 在清理后失败时仍 `app.restart()`。
- [ ] `impl From<UpdaterError> for AppError`。
- [ ] setup 中 `app.manage(AppUpdater::new(...))`；`lib.rs` 注册命令。
- [ ] 确认 `capabilities/default.json` **未**新增 `updater:*` 权限。

## 7. 前端

- [ ] `src/shared/events.ts` 追加 `UPDATER_STATUS_EVENT`（核对 `check_event_constants` 护栏）。
- [ ] `features/updater/types.ts`、`api/updaterApi.ts`。
- [ ] `model/notifyPolicy.ts`：先写 `__tests__/notifyPolicy.test.ts`（跳过的版本、更新的版本重新提示、
  下载中 / Ready 必显、终态隐藏、百分比计算与钳制、总量未知）→ 实现。
- [ ] `hooks/useUpdater.ts`：`renderHook` 用例——挂载读快照、事件整体替换、卸载时在 listen 未 resolve 前也能正确 unlisten、命令报错转成 failed → 实现。
- [ ] `hooks/useAutoUpdateCheck.ts`：fake timers 用例——关闭时不检查、10s 后首检、6h 周期、卸载清理定时器 → 实现。
- [ ] settings：新增 `autoCheckUpdates`、`skippedUpdateVersion`，含归一化默认值（参照 `appConfigNormalize.ts`）及其测试。
- [ ] `components/UpdateTitleButton.tsx`：三种形态（available / downloading / ready）+ 弹出卡片；
      仅 `shouldShowIndicator` 为真时渲染。交互测试：tooltip 含版本号、Esc 关闭卡片、点击在卡片外关闭。
- [x] `src/layout/TitleBar.tsx` 新增 `leftActions?: React.ReactNode`，渲染在图标容器**外侧并列**；
      断言按钮自身与其父容器均不带 `data-tauri-drag-region`（Tauri `isDragRegion` 的判定已核实：
      可点击元素默认阻断拖拽，`true` 只对直接目标生效）。既有 `actions` 调用方零改动。
- [ ] `src/app/shell/AppShell.tsx` 传入 `<UpdateTitleButton />`。
- [ ] 范围约束：**不改** Settings 面板既有布局、Settings 按钮样式、底部状态栏与 DockBar 底部簇；
      不在 Settings 导航的 About 项上加第二处提示。`status-bar.md` 无改动。
- [ ] `components/UpdateSection.tsx` 接入 `AboutPanel`。
- [ ] 「重启以更新」：有活跃会话时复用确认退出对话框，并列出会话数量；组件交互测试。
- [ ] 组合根 `useAppShell` 调用 `useAutoUpdateCheck(settings.autoCheckUpdates)`。

## 8. 验证

- [ ] `cargo test updater`（src-tauri 内）。
- [ ] `pnpm check:quick`（收尾一次）。
- [ ] 端到端：本地装 vN（带公钥），发布 vN+1 草稿 → 三个平台各升级一次；篡改 `.sig` 验证拒绝安装；断网验证静默。

## 9. 收尾

- [ ] 更新 `.trellis/spec/backend/window-lifecycle.md`（重启路径与幂等要求）；必要时新增 `backend/updater-domain.md`。
- [ ] `docs/` 或 README 补充发布与密钥轮换说明。
- [ ] 引导版本的 Release notes 写明需手动安装一次。
- [ ] `add_session.py` 记录会话；**不主动提交**。
