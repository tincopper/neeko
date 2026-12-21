# 应用内更新域（updater）

> 代码落点：`src-tauri/src/updater/`（后端）与 `src/features/updater/`（前端）。
> 关闭协议交互见 [`window-lifecycle.md`](./window-lifecycle.md)「应用内升级后的重启」。

---

## 1. 状态机是唯一并发闸门

`updater/machine.rs::transition` 是纯函数，非法转移返回 `InvalidTransition`：

- 同一时刻只可能有一个检查 / 下载 / 安装（`Checking` 时再 `BeginCheck` 被拒）；
- `InstallMode::Manual`（`.deb`）的 `BeginDownload` 被拒；
- `BeginInstall` 只接受 `Ready`（必须先完成下载与验签）。

命令层把它映射为 `AppError::Conflict`。**不要**在 manager 之外再加锁或「是否正在运行」布尔 ——
那是第二份状态。

## 2. 错误按「调用方怎么处理」分类

`GatewayError` 只有四种：`TargetUnsupported`（→ `Unsupported` 状态，不算错误）、
`Transient`（可重试）、`Integrity`（验签失败，**绝不可重试**）、`Other`。
`From<tauri_plugin_updater::Error>` 的 match 必须保留 `_ => Other` 兜底：插件升级新增变体时
退化为不可重试，而不是 panic 或误判为可重试。

## 3. 下载与安装分离，安装前必须清理

- 下载产物留在内存（`Inner::payload`），用户点「重启以更新」才安装；
- 安装前执行 `shutdown_background()`（terminal / remote / watcher / lsp / http / team）；
- Windows NSIS 安装会立刻结束进程 —— 清理顺序不能反；
- 清理后安装失败也必须重启（回到旧版本），不允许半死状态。

## 4. 前端只做快照投影

- 事件名常量：Rust `updater/events.rs::UPDATER_STATUS_EVENT` ↔ 前端 `shared/events.ts`；
- `useUpdaterBridge` 是 `status` 的唯一写点（事件 + 挂载读快照），其余组件经 `useUpdater` 读；
- 命令被拒时**不得**把状态改写成 `Failed`（后端仍是权威，红线 17）；只在 hook 里记 `actionError`；
- 展示偏好（跳过版本）在 `updaterStore` + `localStorage`，不写 `config.json`（config owner 单例）。

## 5. 权限与信任链

- 前端**不**声明 `updater:*` capability：所有操作走自定义命令，安装路径必须经过后端清理；
- 公钥编译进应用（`tauri.conf.json` 的 `plugins.updater.pubkey`），私钥只在 CI Secrets；
- `requireSignedVersion: true`：拒绝「旧签名包 + 伪造高版本号」的降级攻击；
- 发布产物必须含 `latest.json` 与各平台 `.sig`（`bundle.createUpdaterArtifacts: true` +
  `TAURI_SIGNING_PRIVATE_KEY*`；v1 的 `TAURI_PRIVATE_KEY` 在 v2 下不生效）。
- **macOS 的 `bundle.targets` 必须包含 `app`**（`tauri.macos.conf.json` 现为 `["app", "dmg"]`）：
  只有 `dmg` 时 bundler 不把 `app` 计入 updater-enabled targets，`.app.tar.gz` 不会被登记，
  `latest.json` 也就没有 `darwin-*` 条目 —— v1.0.13 首次发布实测踩中（2026-12-03）。
- **本地 `pnpm tauri build` 也会要求签名密钥**（`createUpdaterArtifacts: true` 且无
  `TAURI_SIGNING_PRIVATE_KEY` 时构建失败）：本地打包前 export 私钥与口令；只是开发调试用
  `pnpm tauri dev`，不触发 bundler。

## 6. 扩展点

| 需求 | 只改 |
| --- | --- |
| 镜像 / 备用源 | `plugins.updater.endpoints` 追加 URL（插件按序回退） |
| beta 渠道 | 新的 `TauriGateway` 实例 + 另一组 endpoints |
| 自建更新服务 | 新增 `impl UpdateGateway` |
| 新包形态 | `InstallMode` 新变体 + `platform/updater/<os>.rs`（编译期强制全 match） |

## 7. 测试要点

- 纯函数：状态机全转移、进度节流（100% 必达、未知总量按时间）、安装形态判定；
- manager：FakeGateway + RecordingSink 覆盖「检查命中 / 无更新 / 不支持的平台 / 离线 / Manual 拒下载 /
  并发检查 / 安装前 prepare / 未下载安装被拒 / 安装失败」；
- 前端：notifyPolicy（跳过版本）、bridge（初始快照 + 事件替换 + 卸载退订）、
  自动检查（fake timers）、入口组件（三种形态 + Esc 关闭）；
- `cargo test --lib updater` 与 `vitest run src/features/updater` 是开发期最快的红绿反馈。

## 7. 自动检查的触发集（2026-12-09）

自动检查**不是**一条固定节拍 —— 触发集必须包含「用户在场」的信号。桌面应用的常态是连开数天，
只靠墙钟触发意味着：发布新版本后，距下一次检查可能还有几个小时，用户只能靠手动点检查发现
（实测：v1.0.15 发布后应用一直开着，更新入口始终不出现）。

| 触发 | 参数 | 为什么 |
| --- | --- | --- |
| 启动 | 10s 延迟 | 避开 PTY / LSP 恢复高峰 |
| 周期 | 6h（**上一次结束后**计时） | 兜底：应用常驻但用户不切回窗口 |
| 窗口重新聚焦 | 去抖 30min | 「用户回来了」是唯一可靠的在场信号；切来切去不打远端 |
| 失败退避 | 5m → 15m → 1h → 6h | 启动时一次网络抖动不该让应用瞎 6 小时 |

实现约束（`useAutoUpdateCheck`）：

- **自调度单链 `setTimeout`**，不是 `setInterval`：退避与聚焦触发都要求「上一次结束后再决定
  下一次」，固定节拍表达不了；
- 任一触发先取消在途定时器；`inFlight` 防重入 —— 后端状态机会拒掉并发的 `BeginCheck`（`Busy`），
  但那次拒绝不能被当成检查失败而触发退避；
- 失败**静默**：状态仍由后端推进为 `Failed`（About 页如实展示），前端只决定重试时机（红线 17）；
- 启动那一刻的聚焦事件**不得**绕过启动延迟：`lastFinishedAt` 以「现在」为起点初始化。

护栏：`useAutoUpdateCheck.test.ts` —— 启动/周期/退避两档/成功复位/聚焦去抖/启动不绕过延迟。

## 8. 后台静默检查（`check_background`，2026-12-16）

**问题**：自动检查（启动 / 周期 / 聚焦）原先与手动检查共用 `updater_check`，状态机会先广播
`Checking`、失败再广播 `Failed`。前端入口只在 `available | downloading | ready` 显示
（`notifyPolicy.ts::shouldShowIndicator`），于是**已发现的可用更新会凭空消失**：检查进行中隐藏一次，
网络抖动则隐藏到下一次 6h 周期；且 `useAutoUpdateCheck` 只对 `invoke` 抛错计次，网络失败返回的是
`Ok(Failed)` ⇒ 退避重试（5m/15m/1h）从未真正触发。

**契约**：

- `UpdaterManager::check_background()` 是**单调**检查：只可能把状态推进到 `Available`（或新的可用版本），
  **绝不会让已知可用的更新消失**：
  - `Ready` → 直接返回当前快照（不打扰已下载待安装的更新）；
  - `Checking | Downloading | Installing` → `Err(Busy)`（沿用状态机闸门，不另加布尔锁）；
  - 其余状态：`apply_silent(BeginCheck)`（**不广播** `Checking`）→ `gateway.check()`；
    - `Ok(Some)` → 存 `pending` / 清 `payload` → `apply(Found)` 广播 `Available`；
    - `Ok(None)` / `Err(TargetUnsupported)` / `Err(err)`：若检查前是 `Available{release, install_mode}`，
      则 `apply_silent(RestoreAvailable{..})` 并返回该 `Available`（`Inner::pending` 保持不动）；
      否则按可见检查同样处理（`UpToDate` / `Unsupported` / `Failed`）。
- 状态机新增且只新增一条转移：`(Checking, RestoreAvailable) → Available`（只允许从 `Checking` 回滚，
  不是通配）。
- 命令：`updater_check_background`（后台）与 `updater_check`（手动，行为不变，仍广播 `Checking`）。
- 前端 `useAutoUpdateCheck` 调 `checkBackground()`，并按返回值 `status.kind === 'failed' && retryable`
  计入退避失败次数（`Busy` 等 `invoke` 拒绝仍按失败计次）。`shouldShowIndicator` 语义不变 ——
  **不**在前端记「上一次是否有可用更新」（红线 17）。
- 静默检查期间内部状态短暂是 `Checking`（闸门态），但不广播事件；`Ready` 上发起检查是 no-op。

## 9. changelog 数据源（CI 正文 + GitHub 发布列表 + 缓存，2026-12-16）

**来源**：GitHub Release 正文。用户可见内容由发版流水线生成（不是 GitHub 自动 notes，也不是仅
`latest.json`）：

- `tools/release/release_notes.py` 以 `<上一 tag>..HEAD` 的 conventional commits 生成分类正文
  （`## 新功能` / `## 改进` / `## 修复`，后附 `## Installation`）：`feat` → 新功能、`fix` → 修复、
  `perf|refactor` → 改进；排除 merge commit、非 conventional 提交与 chore/docs/test/ci/build/style；
  条目文本为 `scope: description`。`.github/workflows/build.yml` 的 `Generate release notes` 步骤
  把它写进 `tauri-action` 的 `releaseBody`（`generateReleaseNotes: false`；`fetch-depth: 0` +
  `setup-python` 是必需前置）。脚本单测：`python3 -m unittest tools/release/test_release_notes.py`。
  **编码契约**：git 输出以 UTF-8 显式解码（`errors="replace"`），正文以 UTF-8 写出 ——
  Windows runner 的 locale 是 cp1252，不显式指定时中文 commit 会让 `text=True` 解码失败
  （`stdout` 变 `None`）且重定向的 stdout 写中文会抛 `UnicodeEncodeError`。
- **跨语言契约**：`## 新功能` / `## 改进` / `## 修复` 三个二级标题由
  `src-tauri/src/updater/changelog.rs::parse_release_notes` 解析（兼容 `Features/Improvements/Fixes`；
  其它章节如 `Installation`、`What's Changed` 一律跳过）。**改标题文案必须同时改两侧**
  （`release_notes.py` 的 `CATEGORY_*` 常量与 `changelog.rs::category_for_title`）。

**后端聚合**（`updater/changelog.rs` 纯函数 + `manager.rs`）：

- `gateway.releases()` → `GET https://api.github.com/repos/tincopper/neeko/releases?per_page=100`
  （URL 由 `RELEASES_BASE_URL` 派生，`releases_api_url()`）；未鉴权，**不引入 token**；
  限流 / 网络失败归 `Transient`，解析失败归 `Other`；`parse_releases_json` 为纯函数
  （`tag_name` 去 `v`、`published_at` RFC3339→unix、`body: null` 取空串）。
- `manager.changelog()` → `Changelog`：取当前 `Available | Downloading | Ready` 的 `release`（否则
  `NothingPending`）；按 `(current_version, latest_version)` **缓存**在 `Inner::changelog`（同一对版本
  只拉一次发布列表）；远端返回 `Option`（`.ok()` 降级），`build_changelog` 合并本地 `latest.json`
  的 `notes` 作为兜底条目。
- `build_changelog` 规则：过滤 `(current, latest]`、按版本号倒序去重、截断到
  `MAX_CHANGELOG_RELEASES = 40`、每版本条目上限 `MAX_ENTRIES_PER_RELEASE = 60`（红线 4）；
  `total_versions` 记录截断前的命中总数；`source`：远端实际命中 → `releases`，
  仅本地 notes 兜底 → `latestNotes`。
- 命令：`updater_changelog`（`Commands` 一行转发；无 release 时 `NothingPending` → `AppError::Conflict`）。
- **历史版本**（v1.0.16 及更早，正文只有 Installation）解析结果为空 —— 不是错误，弹窗展示
  「此版本未提供更新内容 / 打开发布页面」。这些历史 Release 没有 changelog（要回溯只能另开 compare API 从提交反推的方案）。

**前端**：`useChangelog(enabled)`（局部状态，不入全局 store；后端已缓存）、`groupChangelog`
（跨版本摊平 → 固定顺序 `feature → improvement → fix` → 空类别省略 → 组内保持版本倒序）、
`formatChangelogRange`（汇总行）；`UpdateDialog`（居中模态，基于 `ui/Dialog`）是富展示面，
`UpdateCard` 只留紧凑状态行 + `查看更新内容` 入口。UI 文案为中文。
