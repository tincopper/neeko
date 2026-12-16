# 应用自动更新提示与更新弹窗改造

## Goal

修复自动升级提示按钮偶发消失；补齐更新 changelog 数据源并在应用内展示多版本分类更新内容；
按参考设计（Magpie 更新弹窗）重做更新弹窗 UI。

## 背景 / 现象

1. **提示按钮偶发消失**：顶部栏 `UpdateTitleButton` 只在 `available / downloading / ready` 显示
   （`model/notifyPolicy.ts::shouldShowIndicator`）。自动检查（启动 + 6h 周期 + 窗口聚焦去抖 30min）
   走同一条 `updater_check`，状态机会先进入 `Checking`（入口消失）再回到 `Available`；若检查撞上网络
   抖动则进入 `Failed`（入口消失），且要等下一次 6h 周期才自动重试 —— 用户看到「更新提示自己没了」。
2. **changelog 不显示**：`.github/workflows/build.yml` 的 `releaseBody` 写死了一段 Installation 说明，
   且给了 `releaseBody` 后 GitHub 不再自动生成 release notes。所以 `latest.json` 的 `notes`（→ 前端
   `ReleaseInfo.notes`）里根本没有更新内容，GitHub Releases 页面本身也没有。
3. **UI 简陋**：顶部栏点开的是 `w-80` 小卡片，notes 被压成 `max-h-40` 的一块纯文本。

## Requirements

### R1 提示入口不再偶发消失

- 后台自动检查（启动 / 周期 / 聚焦）**不得**让已发现的可用更新从界面上消失：
  - 检查进行中不隐藏入口；
  - 检查失败（网络抖动、发布进行中的 404 / 缺平台产物）不覆盖已发现的可用更新；
  - 后台检查结果只会「新增或更新可用版本」，不会把已知可用降级为空。
- 不引入前端镜像状态（红线 17）：状态仍由后端 `UpdateStatus` 单一权威，前端不记「上一次是不是有更新」。
- 自动检查失败后的退避重试（5m → 15m → 1h）要真的生效（当前实现只在命令抛错时计数，网络失败走
  `Ok(Failed)` 不计入退避，实际一直等到 6h 周期）。
- 手动检查（About 页）行为保持不变：能看到 `Checking` 过程。

### R2 补齐 changelog 数据源

- 发版流水线为每个 Release 生成**分类的更新内容**（新功能 / 改进 / 修复），写入 Release 正文
  （保留 Installation 说明），使 GitHub Releases 页与应用内同时有内容可读。
- 应用内展示 `(当前版本, 最新版本]` 区间内**多个版本聚合**的更新内容，每条带版本角标，按类别分组
  （与参考图一致：分组内按版本从新到旧）。
- 需要展示的版本数超过上限时截断，并如实告知「N 个版本 · 显示最新 M 个, vA – vB」。
- 降级：远端发布列表拉取失败 / 限流时，至少展示当前 `latest.json` 里带的 notes（若可解析）；
  两者都不可用时给出明确提示与「打开发布页面」入口，不阻断下载 / 安装主流程。
- 历史 Release（v1.0.16 及更早）正文没有 changelog：应用不得因此报错，只是这些版本没有条目。

### R3 更新弹窗 UI 重做

- 顶部栏更新入口改为打开**居中模态弹窗**（复用 `src/ui/Dialog`），布局对齐参考图：
  - 头部：`更新到 vX` + 副标题 `自 vY 以来的更新内容`；
  - 正文（可滚动）：版本汇总行 + 按 `新功能 / 改进 / 修复` 分组的条目列表（条目前圆点，条目后紧跟
    次要色版本角标）；
  - 底部：左侧轻量操作（`跳过此版本` / `撤销跳过`），右侧 `稍后` + 主按钮。
- 状态覆盖完整：`available`（可原地升级 → `下载并安装`；manual 包管理器安装 → `打开发布页面`）、
  `downloading`（进度条 + 百分比 + 已下载/总量，主按钮禁用）、`ready`（`重启以更新`）、
  `installing`（进度提示，禁用）、`failed`（可重试时主按钮 `重试`）。
- 界面文案统一为中文（与参考图一致）；既有功能不丢失：跳过版本、撤销跳过、Esc / 点遮罩关闭。
- About 页 `UpdateSection` 保留紧凑卡片，并可打开同一个更新弹窗查看更新内容。

## 约束

- 不新增 Tauri capability / 前端不直接 `updater:*`；GitHub 发布列表由 Rust 后端拉取。
- 不新增第三方依赖（`reqwest` / `serde_json` / `chrono` 已在依赖内）。
- 单次 IPC 返回 ≤ 2MB（红线 4）：changelog 条目数与版本数都必须有上限。
- 事件名不变（不新增 Tauri 事件）；新增命令须登记进 `neeko_invoke_handler!`。
- 测试：纯函数 100%（解析 / 分组 / 版本比较 / 状态机转移）；manager 核心路径；前端组件关键交互。

## Acceptance Criteria

- [x] 后台检查进行中、以及后台检查失败（可重试错误）后，已发现的可用更新入口保持可见（Rust + 前端测试覆盖）。
- [x] 自动检查失败会进入退避重试（前端测试覆盖 `failed.retryable` 计次路径）。
- [x] 发版流水线产出的 Release 正文包含 `## 新功能 / ## 改进 / ## 修复` 分类条目（脚本有单测，可在本地对
      既有 git 历史运行生成预览），并保留 Installation 说明。
- [x] `updater_changelog` 命令返回 `(current, latest]` 区间聚合结果：按版本倒序、按类别分组、有上限、
      带 `source` 降级来源标记；GitHub 拉取失败时回退到 `latest.json` 的 notes。
- [x] 顶部栏入口打开居中模态弹窗，视觉与交互对齐参考图（头部 / 汇总行 / 分类列表 + 版本角标 / 底部按钮）。
- [x] 弹窗覆盖 available（inPlace / manual）、downloading、ready、installing、failed 五个状态，
      跳过 / 撤销跳过 / Esc / 遮罩关闭可用。
- [x] `pnpm check:quick` 通过；`cargo test --lib updater` 与 `vitest run src/features/updater` 全绿。
- [x] `.trellis/spec/backend/updater-domain.md` 同步：后台静默检查语义、changelog 数据源与 CI 正文契约。

## Notes

- 参考设计图（Magpie 更新弹窗）：
  - 头部：`更新到 v0.1.6439` + `自 v0.1.6320 以来的更新内容`
  - 汇总：`119 个版本 · 显示最新 40 个, v0.1.6400 – v0.1.6439`
  - 分组：`新功能 8` / `改进 31` / `修复 n`，条目 = 圆点 + 文本 + 版本角标
  - 底部：`稍后` + 主按钮 `重启以更新`
- 现有实现落点：`src-tauri/src/updater/`（machine / manager / gateway / commands / types）、
  `src/features/updater/`（api / hooks / model / store / components）。
