# 实施计划：自动更新提示修复 + changelog 聚合 + 更新弹窗重做

> 关联：`./prd.md`、`./design.md`。TDD 顺序：先 Red（测试）→ Green → Refactor。
> 红绿反馈命令（单点观察，不是门禁）：
> - Rust：`cargo test --lib updater`（在 `src-tauri/` 下）
> - 前端：`pnpm vitest run src/features/updater`
> - 发版脚本：`python3 -m unittest tools/release/test_release_notes.py`
> 收尾只跑一次 `pnpm check:quick`。

## 阶段 A：后端 —— 后台静默检查（R1）

- [x] A1 `machine.rs`：新增 `Action::RestoreAvailable { release, install_mode }`，转移表仅加
      `(Checking, RestoreAvailable) → Available`；补单测（允许来源 / 拒绝其它来源）。
- [x] A2 `manager.rs`：`Publish { Yes, Silent }` + `apply_with / apply / apply_silent`；
      新增 `check_background()`（Ready 直接返回、忙态 `Busy`、`Checking` 不广播、失败/无信息时对
      已知 `Available` 回滚并保持 `pending`）。补测试：静默成功更新、静默失败保持 available 且无
      `Checking` 事件、`UpToDate` 上失败正常发布 `Failed`、`Ready` 上不动作、`Downloading` 上 `Busy`。
- [x] A3 `commands.rs`：新增 `updater_check_background`；`lib.rs` 的 `neeko_invoke_handler!` 登记。
- [x] A4 前端 `api/updaterApi.ts` 加 `checkBackground()`；`useAutoUpdateCheck` 改用它并按
      `status.kind === 'failed' && status.retryable` 计次；更新既有测试 + 新增退避用例。

**回滚点**：A 完成后（A 只改变后台检查语义，手动检查与事件契约不变）。

## 阶段 B：后端 —— changelog 数据源（R2）

- [x] B1 `types.rs`：新增 `ChangelogCategory / ChangelogEntry / ChangelogRelease / ChangelogSource /
      Changelog`、`RemoteRelease`；序列化 camelCase 断言测试。`mod.rs` 导出。
- [x] B2 `updater/changelog.rs`（新文件）：`parse_version` / `parse_release_notes` / `build_changelog`；
      常量 `MAX_CHANGELOG_RELEASES = 40`、`MAX_ENTRIES_PER_RELEASE = 60`；按 design §2.6 铺满单测
      （含等号边界、非法版本、cap 截断、兜底合并、source 判定）。
- [x] B3 `gateway.rs`：`UpdateGateway::releases()` + `RemoteRelease`；`TauriGateway` 持
      `reqwest::Client`；`parse_releases_json` 纯函数 + 单测；API URL 由 `RELEASES_BASE_URL` 派生 +
      一致性单测；`new()` 去掉 `const`（同步 `boot.rs` 调用处）。
- [x] B4 `manager.rs`：`Inner.changelog` 缓存 + `changelog()`（缓存命中 / 远端失败降级 / `NothingPending`）
      + 测试（FakeGateway 加 `releases()`，用计数器断言缓存只拉一次）。
- [x] B5 `commands.rs`：新增 `updater_changelog` 并登记进 `neeko_invoke_handler!`；
      `UpdaterError::NothingPending` → `AppError::Conflict`（已有映射，复核）。

**回滚点**：B 完成后（不改既有状态机行为，只新增查询路径）。

## 阶段 C：发版流水线 —— 分类 Release 正文（R2）

- [x] C1 `tools/release/release_notes.py`：按 design §2.8 实现（上一 tag 探测、分类、排除、输出 markdown
      + 保留 Installation 段）；`tools/release/test_release_notes.py` 单测（可用临时 git 仓库或纯函数
      入参形式测分类与渲染）。
- [x] C2 本地自检：`python3 tools/release/release_notes.py` 在仓库上跑一次，肉眼确认 v1.0.16 之后的
      分类结果符合预期（同时验证与 Rust `parse_release_notes` 往返：可用一条命令/单测喂同一输出）。
- [x] C3 `.github/workflows/build.yml`：Checkout 加 `fetch-depth: 0`；新增 `Generate release notes`
      步骤写 `$GITHUB_OUTPUT` 的 `body`；`tauri-action` 的 `releaseBody` 改为
      `${{ steps.notes.outputs.body }}`。逐行核对 shell 兼容（Windows runner 用 `shell: bash`）。

**回滚点**：C 独立于 A/B；出问题回退 workflow 步骤即可（应用侧自动降级到 notes 缺失）。

## 阶段 D：前端 —— 更新弹窗（R3）

- [x] D1 `types.ts` 补 `Changelog*` 类型；`api/updaterApi.ts` 加 `changelog()`。
- [x] D2 `model/changelogGroups.ts`（`groupChangelog`）+ `model/format.ts`（`formatChangelogRange`）+
      单测（分组顺序、空类别省略、版本倒序、汇总行字段）。
- [x] D3 `hooks/useChangelog.ts` + 单测（成功 / 失败 / 卸载忽略在途 / 重新启用重拉）。
- [x] D4 `components/buttonStyles.ts`（从 `UpdateCard.tsx` 抽出按钮样式常量）；
      `components/UpdateDialog.tsx`（design §3.4 结构、五种状态、跳过/撤销跳过/稍后/重试）+
      `UpdateDialog.test.tsx`。
- [x] D5 `components/UpdateTitleButton.tsx` 改用 `UpdateDialog`（去掉手写 popover 关闭逻辑）+
      更新 `UpdateTitleButton.test.tsx`。
- [x] D6 `components/UpdateCard.tsx` 中文化 + 移除原文本 `Notes` 块、加 `查看更新内容` 打开弹窗；
      `UpdateSection.tsx` 文案中文化；补卡片测试。

**回滚点**：D 与 A/B 可独立合并（后端不返回 changelog 时前端走错误/降级展示）。

## 阶段 E：收尾

- [x] E1 同步 spec：`.trellis/spec/backend/updater-domain.md` 增补「后台静默检查语义」「changelog 数据源、
      缓存与 Release 正文契约（含标题文案）」「新命令清单」。
- [x] E2 `pnpm check:quick` 跑一次并转绿（eslint / tsc / fmt / clippy / 仓库护栏 / 相关单测）。
- [x] E3 `python3 -m unittest tools/release/test_release_notes.py` 通过。
- [x] E4 验收对照 PRD Acceptance Criteria 逐项勾选；`add_session.py` 记录会话。

## 审查要点（自查 / 评审）

- 红线 4：`updater_changelog` 返回体有界（版本 ≤ 40，每版本条目 ≤ 60）。
- 红线 5：未新增 Tauri 事件名；`UPDATER_STATUS_EVENT` 未改。
- 红线 6：`updater_check_background` / `updater_changelog` 命令体只有一行转发。
- 红线 9：`updater/mod.rs` 只加 `mod changelog;` 与 `pub use`（文件已非极薄 —— 保持不新增业务 `fn`）。
- 红线 17：前端不缓存「上一次是不是 available」；消失问题由后端静默检查解决。
- 红线 3：无新增阻塞 IO（`reqwest` 为 async；`spawn_blocking` 仅既有安装路径）。
- clippy：`missing_docs` 对新增 `pub` 项全覆盖；`unwrap_used` / `expect_used` 仅测试；
  `must_use_candidate` 注意补 `#[must_use]`。
- 前端样式只走 design tokens（`bg-bg-primary` / `text-text-muted` / `border-border-subtle` 等），
  不写裸色值。
