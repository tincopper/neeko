# 技术设计：自动更新提示修复 + changelog 聚合 + 更新弹窗重做

> 关联 PRD：`./prd.md`。落点：`src-tauri/src/updater/`、`src/features/updater/`、
> `.github/workflows/build.yml`、`tools/release/`、`.trellis/spec/backend/updater-domain.md`。

## 1. 根因与对策总览

| 现象 | 根因 | 对策 |
| --- | --- | --- |
| 入口偶发消失 | 后台检查把 `Available` 推进到 `Checking`（发布即隐藏），失败再推进到 `Failed`（继续隐藏 6h） | 新增**静默后台检查**：不发布 `Checking`；失败/无信息时回滚到已知 `Available` |
| 退避不生效 | `updater_check` 网络失败返回 `Ok(Failed)`，前端 `catch` 不计次 | 后台检查命令直接返回 `UpdateStatus`，前端按 `status.kind === 'failed' && retryable` 计次 |
| changelog 空白 | `releaseBody` 写死 Installation，压掉了 GitHub 自动 notes；`notes` 里没有更新内容 | CI 生成分类正文 + 后端拉 releases 列表 + 聚合 |
| UI 简陋 | 顶部栏小卡片 + 纯文本 notes | `UpdateDialog` 居中模态弹窗，分类分组 + 版本角标 |

## 2. 后端

### 2.1 状态机扩展（`machine.rs`）

新增一个 `Action`，只解决「静默检查未产生新信息时回滚」：

```rust
/// 静默检查（后台自动检查）未得到新信息：恢复检查前的已知可用快照。
RestoreAvailable { release: ReleaseInfo, install_mode: InstallMode },
```

转移表只加一条（其余不变，`_ => Err(invalid)` 保持收紧）：

```rust
(S::Checking, Action::RestoreAvailable { release, install_mode })
    => Ok(S::Available { release, install_mode }),
```

- 只允许从 `Checking` 恢复，且只能恢复成 `Available`（不是通用 wildcard）。
- 用 `Found` 复用会语义失真（并非新发现），显式 `RestoreAvailable` 更可读、可断言。
- `transition` 仍是唯一并发闸门（`Checking` 期间再 `BeginCheck` 依然被拒）。

### 2.2 manager：两条检查路径

```rust
impl<G: UpdateGateway> UpdaterManager<G> {
    /// 可见检查（手动）：与现状一致，发布 `Checking` → 结果。
    pub async fn check(&self) -> Result<UpdateStatus, UpdaterError>;

    /// 静默检查（后台自动触发）：不发布 `Checking`，且**单调**——
    /// 只可能把状态推进到「可用更新」，绝不会让已知可用的更新消失。
    pub async fn check_background(&self) -> Result<UpdateStatus, UpdaterError>;
}
```

`apply` 拆成两个入口共享同一实现：

```rust
enum Publish { Yes, Silent }
fn apply_with(&self, action: Action, publish: Publish) -> Result<UpdateStatus, InvalidTransition>;
fn apply(&self, action: Action) -> ...        // Publish::Yes，现有调用点不改
fn apply_silent(&self, action: Action) -> ... // Publish::Silent
```

`check_background` 流程：

1. 读当前状态 `prev`：
   - `Ready` → 直接返回（已下载待安装，回滚风险最大，不打扰）；
   - `Checking / Downloading / Installing` → `Err(UpdaterError::Busy)`（沿用状态机闸门）；
   - 其余继续。
2. `apply_silent(BeginCheck)` —— 内部进入 `Checking`，**不广播**。
3. `self.gateway.check().await`：
   - `Ok(Some(pending))` → 存 `pending` / 清 `payload` → `apply(Found{release,install_mode})`（发布 `Available`）。
   - `Ok(None)` / `Err(TargetUnsupported)` / `Err(err)`：
     - 若 `prev` 是 `Available{ release, install_mode }` → `apply_silent(RestoreAvailable{..})`，
       返回该 `Available`（`Inner::pending` 保持不变，不丢已命中的待安装对象）；
     - 否则按可见检查同样处理（`NotFound` → `UpToDate`；`Unsupported` → `Unsupported`；
       `Err` → `fail(&err)`，发布 `Failed`）。返回最终快照。

不变量：
- 静默检查期间 `status()` / 下一次 `updater_get_status` 可能短暂是 `Checking`（内部闸门态），
  但**不广播事件**，前端 store 不会看到它；若此时前端挂载读快照，读到 `Checking` 会让入口隐藏
  一瞬间 —— 可接受（挂载只发生一次，且下一次事件/检查会纠正）。若实现简单可控，也可以让
  `status()` 读到的是 `prev`：不做，避免多加一层影子状态。
- `Failed`/`UpToDate`/`Unsupported`/`Idle` 上的静默检查与可见检查结果一致（只是少了 `Checking` 广播）。

### 2.3 命令层（`commands.rs`）

```rust
/// 后台静默检查（自动触发）：不广播 Checking，且不会让已知可用更新消失。
#[tauri::command]
pub async fn updater_check_background(
    updater: State<'_, Arc<AppUpdater>>,
) -> Result<UpdateStatus, AppError> { updater.check_background().await.map_err(Into::into) }

/// 聚合 changelog（弹窗打开时按需拉取；后端缓存）。
#[tauri::command]
pub async fn updater_changelog(
    updater: State<'_, Arc<AppUpdater>>,
) -> Result<Changelog, AppError> { updater.changelog().await.map_err(Into::into) }
```

- 两条都登记进 `src-tauri/src/lib.rs` 的 `neeko_invoke_handler!`。
- `updater_changelog` 在没有待安装更新时返回 `UpdaterError::NothingPending`（→ `AppError::Conflict`）。

### 2.4 数据契约（`types.rs`，前端 `types.ts` 逐字段对齐，camelCase）

```rust
pub enum ChangelogCategory { Feature, Improvement, Fix }   // -> "feature" | "improvement" | "fix"

pub struct ChangelogEntry {
    pub category: ChangelogCategory,
    pub text: String,          // 条目文本（已去掉 markdown bullet 前缀）
}

pub struct ChangelogRelease {
    pub version: String,       // 不带 `v` 前缀，与 ReleaseInfo.version 同形
    pub pub_date_unix: Option<i64>,
    pub entries: Vec<ChangelogEntry>,
}

pub enum ChangelogSource { Releases, LatestNotes }  // -> "releases" | "latestNotes"

pub struct Changelog {
    pub current_version: String,
    pub latest_version: String,
    pub total_versions: usize,              // (current, latest] 区间内命中的版本总数
    pub releases: Vec<ChangelogRelease>,    // 最新在前，≤ MAX_CHANGELOG_RELEASES
    pub source: ChangelogSource,
}
```

常量：`MAX_CHANGELOG_RELEASES = 40`（与参考图「显示最新 40 个」一致）。

### 2.5 GitHub 发布列表（gateway）

```rust
/// 远端发布列表的一条（notes 为 Release 正文原文）。
pub struct RemoteRelease {
    pub version: String,
    pub pub_date_unix: Option<i64>,
    pub notes: String,
}
```

- `UpdateGateway` 新增 `fn releases(&self) -> impl Future<Output = Result<Vec<RemoteRelease>, GatewayError>> + Send;`
  （与 `check` 同一个远端源，测试 fake 与 `TauriGateway` 各补一个实现）。
- `TauriGateway` 持 `reqwest::Client`（`new()` 由 `const fn` 改为普通 `fn`，构建超时 ~10s 的 client）。
- 请求：`GET https://api.github.com/repos/tincopper/neeko/releases?per_page=100`，
  头：`Accept: application/vnd.github+json`、`User-Agent: neeko-updater`。
  URL 由 `RELEASES_BASE_URL` 派生（单源，附单测断言 owner/repo 一致）。
- 错误归类复用 `GatewayError`：网络/非 2xx/限流(403,429) → `Transient`；JSON 解析失败 → `Other`。
- 解析抽成纯函数 `parse_releases_json(&str) -> Result<Vec<RemoteRelease>, GatewayError>`：
  `tag_name` 去 `v` 前缀、`published_at` RFC3339 → unix 秒（`chrono`）、`body` 为 `null` 时取空串。
  单测直接喂 JSON 字面量（不发真实网络）。

### 2.6 changelog 解析 / 聚合（新文件 `updater/changelog.rs`，纯函数）

```rust
/// 把 Release 正文解析为分类条目。识别的二级标题：
/// `## 新功能` / `## 改进` / `## 修复`（兼容英文 `## Features` / `## Improvements` / `## Fixes`）。
/// 其余章节（`## Installation`、GitHub 自动生成的 `## What's Changed` 等）全部跳过。
/// 条目行：`- xxx` / `* xxx`（去掉前缀并 trim）；空行与其它行忽略。
pub fn parse_release_notes(body: &str) -> Vec<ChangelogEntry>;

/// 版本号解析（去 `v` 前缀，数字段，最多 3 段，忽略 `-pre`/`+build` 后缀）；非法返回 None。
pub fn parse_version(raw: &str) -> Option<(u64, u64, u64)>;

/// 聚合：入参为本地最新发布信息 + （可能为 None 的）远端列表。
pub fn build_changelog(
    release: &ReleaseInfo,
    remote: Option<Vec<RemoteRelease>>,
    cap: usize,
) -> Changelog;
```

`build_changelog` 规则：

1. 候选集 = 远端列表（`remote = Some` 时）；额外把本地 `release`（来自 `latest.json`）作为
   **兜底条目**合并：若候选集里没有 `release.version`，或该版本解析后没有任何条目，则用
   `parse_release_notes(release.notes)` 补一条（`notes` 为 `None` 时条目不补）。
2. 过滤：`parse_version(current) < v <= parse_version(latest)`；版本号非法或越界丢弃。
3. 排序：按版本号倒序（最新在前）；同版本去重。
4. 截断：保留前 `cap` 条；`total_versions` = 过滤后的总数（截断前）。
5. `source`：远端列表可用（`Some`）且至少命中一个版本 → `Releases`；否则 `LatestNotes`
   （此时 `releases` 至多包含本地 `release` 这一条）。

不变量：
- 输出条数 ≤ `cap`，每版本条目数上限 `MAX_ENTRIES_PER_RELEASE = 60`（防 2MB IPC 边界，红线 4）。
- 纯同步函数，无 IO；100% 分支单测。

### 2.7 manager：changelog 获取与缓存

```rust
// Inner<G::Pending> 增加：
changelog: Option<Changelog>,
```

- `changelog(&self)`：
  1. 从当前状态取 `release`：`Available | Downloading | Ready` 的 `release`，否则
     `Err(UpdaterError::NothingPending)`。
  2. 缓存命中判据：`Inner.changelog` 的 `(current_version, latest_version)` 与当前一致 → 直接返回。
  3. 否则 `let remote = self.gateway.releases().await.ok();` →
     `build_changelog(&release, remote, MAX_CHANGELOG_RELEASES)`（`build_changelog` 对纯本地兜底不做网络，
     失败已在 `.ok()` 里降级为 `None`）。
  4. 写回缓存，返回。

- 缓存失效：`Found` 推进到新的 `release.version` 时天然 miss（key 含版本号）；下载/就绪切换不改版本号，
  继续命中。

### 2.8 发版流水线（`.github/workflows/build.yml` + `tools/release/release_notes.py`）

- Checkout 增加 `fetch-depth: 0`（需要历史与 tag 计算上一版）。
- 新增步骤 `Generate release notes`（`id: notes`, `shell: bash`）：
  ```bash
  {
    echo 'body<<__NEEKO_NOTES_EOF__'
    python3 tools/release/release_notes.py
    echo '__NEEKO_NOTES_EOF__'
  } >> "$GITHUB_OUTPUT"
  ```
- `tauri-action` 的 `releaseBody` 改为 `${{ steps.notes.outputs.body }}`。
- 脚本 `tools/release/release_notes.py`（标准库 + `git log`，按提交信息分类）：
  - 范围：`<上一 tag>..HEAD`；上一 tag = `git tag --list 'v*' --sort=-v:refname` 中排除当前
    `v{package.json version}` 后的第一个（无 tag → 全部历史）。
  - 排除：merge commit；type ∈ `chore/docs/test/ci/build/style`；非 conventional 提交。
  - 分类：`feat` → 新功能；`fix` → 修复；`perf` / `refactor` → 改进。
  - 条目文本：`scope: description`（无 scope 时仅 description）；去掉 `!`。
  - 输出（空类别整节省略，每节按 git 顺序（新→旧））：
    ```markdown
    ## 新功能
    - git: add commit context menu to git log and history

    ## 改进
    - ...

    ## 修复
    - ...

    ## Installation
    ...（原 Installation 段原样保留）
    ```
  - 提供 `--section` / 函数级单测（`tools/release/test_release_notes.py`，python `unittest`）：
    分类、排除、scope 拼接、空历史、无上一 tag。
- 说明：此契约必须与 §2.6 的解析器同步（标题文案是跨语言契约，写在 `updater-domain.md`）。

## 3. 前端

### 3.1 类型与 API

- `src/features/updater/types.ts`：补 `ChangelogCategory / ChangelogEntry / ChangelogRelease /
  ChangelogSource / Changelog`（与 Rust 逐字段对齐）。
- `src/features/updater/api/updaterApi.ts`：
  - `check()`（手动，保持 `updater_check`）
  - `checkBackground(): Promise<UpdateStatus>` → `updater_check_background`
  - `changelog(): Promise<Changelog>` → `updater_changelog`

### 3.2 自动检查 hook（`useAutoUpdateCheck.ts`）

- 调用改 `updaterApi.checkBackground()`。
- 失败计次：`const status = await updaterApi.checkBackground();`
  `if (status.kind === 'failed' && status.retryable) failures += 1; else failures = 0;`
- `catch`（`Busy` 等命令拒绝）仍按失败计次，保持既有实现（下次调度后成功即复位）。
- 退避序列、聚焦去抖、启动延迟不变。

### 3.3 纯函数（`model/`）

- `changelogGroups.ts`：
  ```ts
  export interface ChangelogGroup {
    category: ChangelogCategory;      // 固定顺序 feature → improvement → fix
    entries: { text: string; version: string }[];
  }
  export function groupChangelog(changelog: Changelog | null): ChangelogGroup[];
  ```
  规则：跨版本摊平条目；按类别分组（空类别不产出）；组内按版本倒序（`releases` 已是倒序，保持稳定）；
  类别标签/顺序映射放组件层常量（`categoryLabel: Record<ChangelogCategory, string>`）。
- `changelogSummary.ts`（或并入 `format.ts`）：`formatChangelogRange(changelog)` →
  `{ total, shown, from, to }`，供汇总行渲染 `N 个版本 · 显示最新 M 个, vA – vB`。
- `format.ts` 复用 `formatBytes / formatReleaseDate`。

### 3.4 新组件 `UpdateDialog.tsx`（替换顶部栏的小卡片）

- 基于 `src/ui/Dialog`（Radix）：`Dialog open onOpenChange` + `DialogContent`（覆盖默认
  `max-w-[480px] p-6` → `w-[560px] max-w-[92vw] p-0 gap-0 overflow-hidden rounded-xl bg-bg-primary`）。
- 结构：
  - `header`（`px-5 py-4 border-b border-border-subtle`）：`更新到 v{latest}`（`text-ui-lg font-semibold`）
    + 同行次要文案 `自 v{current} 以来的更新内容`（`text-meta text-text-muted`）。
  - `body`（`px-5 py-3 max-h-[min(60vh,440px)] overflow-y-auto`）：
    - 汇总行（`text-meta text-text-muted`）：`{total} 个版本 · 显示最新 {shown} 个, v{from} – v{to}`；
      `source === 'latestNotes'` 时附加提示（如 `仅显示最新版本的更新内容`）。
    - 类别区块：标题 `{标签} {count}`（`text-ui-md font-semibold`）；列表 `ul > li`：左侧 `•`（或
      2px 圆点）、文本 `text-meta text-text-primary`、紧跟版本角标 `v{version}`
        （`text-meta text-text-muted font-mono ml-1`）。
    - 加载中：`正在加载更新内容…` + `Loader2` 旋转；
    - 加载失败（`useChangelog` 的 error）：`无法获取更新内容` + `打开发布页面` 链接按钮。
    - `downloading`：正文顶部展示进度条 + `{formatBytes(downloaded)} / {formatBytes(total)}` + `{percent}%`；
    - `installing`：`安装中… Neeko 将自动重启`。
  - `footer`（`px-5 py-4 border-t border-border-subtle flex items-center justify-between`）：
    - 左：`跳过此版本` / `撤销跳过`（ghost，仅在 `available` 时）；
    - 右：`稍后`（secondary，`onOpenChange(false)`）+ 主按钮（按状态）：
      - `available` + `inPlace` → `下载并安装`
      - `available` + `manual` → `打开发布页面`
      - `downloading` → `下载中 {percent}%`（disabled）
      - `ready` → `重启以更新`
      - `installing` → `安装中…`（disabled）
      - `failed` → 可重试时 `重试`（调 `check`）
- 交互：Esc / 遮罩 / `稍后` 关闭；遮罩点击由 Radix `DialogContent` 默认处理。
- Props：`{ open, onOpenChange }`，其余全部来自 `useUpdater()` + `useChangelog(open && hasRelease)`。
- 复用已有按钮样式常量（把 `UpdateCard.tsx` 里的 `primaryButton / secondaryButton / ghostButton`
  提到 `components/buttonStyles.ts`，两处共用，避免复制）。

### 3.5 `UpdateTitleButton.tsx`

- 去掉 popover 定位与 `mousedown`/`keydown` 手工关闭逻辑（改由 Radix Dialog 处理）；
- 点击 → `setOpen(true)`；`visible === false` 时 `dialogOpen` 派生为 `false`（组件已不渲染按钮，
  弹窗也随之关闭：`open && visible`）；
- 图标 / tooltip / 角标逻辑不变（文案中文化）。

### 3.6 `UpdateCard.tsx`（About 页紧凑卡片）

- 文案中文化；`Notes` 原始文本块移除，替换为：有 `release` 时显示 `查看更新内容`（ghost）→ 打开
  `UpdateDialog`；无 release 时保持原有状态行（idle / checking / upToDate / unsupported / failed）。
- 其余状态与按钮语义保持不变（与弹窗不重复实现：弹窗是富展示面，卡片只留状态与主操作）。

### 3.7 `useChangelog` hook（`hooks/useChangelog.ts`）

- 入参 `enabled: boolean`；`enabled` 变 true 时调用 `updaterApi.changelog()`；
  `enabled` 变 false / 卸载时丢弃在途结果（`disposed` 标志，同 `useUpdaterBridge` 模式）。
- 返回 `{ state: { status: 'idle' | 'loading' | 'ready' | 'error'; changelog: Changelog | null; message?: string } , reload }`。
- 局部状态即可（不入全局 store）：changelog 由后端缓存，重开弹窗再取是廉价的。

## 4. 跨端契约同步清单

| 契约 | Rust | TS | 说明 |
| --- | --- | --- | --- |
| `Changelog*` | `updater/types.rs` | `features/updater/types.ts` | camelCase 对齐 |
| 命令名 | `commands.rs` + `lib.rs` 注册 | `api/updaterApi.ts` | `updater_check_background` / `updater_changelog` |
| Release 正文标题 | `updater/changelog.rs` 解析 | — | 与 `tools/release/release_notes.py` 同文案 |
| `UpdateStatus` | 不改（无新变体） | 不改 | 仅新增 `Action`（不跨端） |

## 5. 测试计划

**Rust（`cargo test --lib updater`）**
- `machine.rs`：`RestoreAvailable` 仅 `Checking → Available`；其它来源被拒。
- `manager.rs`：静默检查成功更新可用版本；静默检查离线时保持 `Available` 且**无** `Checking` 广播；
  静默检查在 `UpToDate` 上失败 → 发布 `Failed`；静默检查在 `Ready` / `Downloading` 上不动作；
  `changelog` 缓存命中只拉一次（FakeGateway 计数）、`NothingPending`、远端失败回退 `LatestNotes`。
- `changelog.rs`：解析中文/英文标题、跳过 Installation / What's Changed、`-`/`*` 条目、版本过滤
  （含等号边界与非法版本）、倒序、cap 截断、`total_versions`、兜底合并本地 notes、source 判定、
  条目数上限。
- `gateway.rs`：`parse_releases_json`（正常、`body: null`、非法 JSON、非法日期降级 `None`）、
  API URL 与 `RELEASES_BASE_URL` 同源。
- `tools/release/test_release_notes.py`：分类 / 排除 / scope / 空段省略 / Installation 保留。

**前端（`vitest run src/features/updater`）**
- `model/changelogGroups.test.ts`：分组顺序、空类别省略、组内版本倒序、`null` 入参。
- `model/notifyPolicy.test.ts`：现有用例保持（`checking/failed` 隐藏入口不变 —— 消失问题由后端静默检查解决）。
- `hooks/useAutoUpdateCheck.test.ts`：改 mock 为 `checkBackground`；新增「返回 retryable failed 进入退避」。
- `hooks/useChangelog.test.ts`：加载成功 / 失败 / 卸载后忽略在途结果 / 重新加载。
- `components/UpdateDialog.test.tsx`：分组与版本角标渲染、汇总行、loading/error、`available(inPlace/manual)`、
  `downloading`（进度条 + 禁用主按钮）、`ready`（重启按钮调 `installAndRestart`）、`installing`、`failed`
  重试、`稍后` 关闭、`跳过此版本` 调用 `skipVersion`。
- `components/UpdateTitleButton.test.tsx`：入口显隐、点击打开弹窗、`visible=false` 不再渲染。
- `components/UpdateCard`（若新增测试文件）：`查看更新内容` 打开弹窗、状态行渲染。

## 6. 里程碑 / 落地顺序（详见 `implement.md`）

1. 后端状态机 + manager 静默检查 → 命令 + 注册 → 测试。
2. 后端 changelog：类型契约 → 解析/聚合纯函数 → gateway releases → manager 缓存 → 命令 → 测试。
3. 发版脚本 + workflow 接线 + 脚本单测。
4. 前端类型 / API / 纯函数 → hook → `UpdateDialog` 组件 → 接入标题栏 + About 卡片 → 测试。
5. `updater-domain.md` 同步 + `pnpm check:quick`。

## 7. 风险与降级

- **GitHub API 限流（未鉴权 60/h/IP）**：后端缓存（按版本对）且仅在弹窗打开时拉取；失败降级到
  `latest.json` notes（`source: latestNotes`）。不引入 token（避免凭据存储面）。
- **历史版本无 changelog**：解析结果为空 → 弹窗只展示可解析的版本或退化为「打开发布页面」；
  不视为错误。
- **CI 正文格式漂移**：标题文案是跨语言契约，脚本与 Rust 解析器各有单测；`updater-domain.md` 记录契约。
- **静默检查内部短暂 `Checking`**：不广播，影响面仅限「恰好在检查中挂载读取快照」的一次读取。
- **回滚点**：后端（2.1–2.4）与前端（3.x）可分别合并；CI 改动独立，回滚不影响应用行为（只是退化为
  只有 Installation 正文 → changelog 为空但弹窗可用）。
