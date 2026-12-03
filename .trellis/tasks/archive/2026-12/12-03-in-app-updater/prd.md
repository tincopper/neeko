# 应用内版本更新与版本提示

## Goal

让已安装的 Neeko 能发现 GitHub Releases（https://github.com/tincopper/neeko/releases）上的新版本：
有新版本时提示用户；在支持原地升级的安装形态下，由用户决定时机，完成下载 → 验签 → 安装 → 重启。

## 现状（2026-12-03 调研）

- 最新 Release v1.0.12 只有安装包（`dmg` / `AppImage` / `deb` / `x64-setup.exe`），**没有**
  `latest.json`、`.sig`、`.app.tar.gz` —— 客户端目前没有可查询的更新清单。
- `.github/workflows/build.yml` 注入的是 Tauri v1 变量名 `TAURI_PRIVATE_KEY` / `TAURI_KEY_PASSWORD`，
  v2 只认 `TAURI_SIGNING_PRIVATE_KEY` / `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`，当前签名实际未生效。
- `tauri.conf.json` 未配置 `bundle.createUpdaterArtifacts` 与 `plugins.updater`。
- 1.0.12 及更早的版本没有内置更新器 —— 第一个带更新器的版本（引导版本）必须由用户手动安装一次。

## Requirements

### R1 发布侧产出可验证的更新清单
- 每次 tag 发布时，Release 附带 `latest.json` 和各平台更新包的 minisign 签名（`.sig`）。
- 私钥只存在 GitHub Secrets；公钥编译进应用。

### R2 版本检查
- 启动后延迟检查（不与启动期 PTY / LSP 恢复争抢资源），之后周期检查（应用常连开数天）。
- About 页提供「检查更新」手动入口。
- 自动检查可在设置中关闭（默认开启）。
- 自动检查失败（离线、清单暂不可用）**静默**；手动检查失败要展示原因，可重试的给出重试按钮。
- 远端清单没有当前平台的产物（如 Intel mac）时显示「不支持」，不当作错误。

### R3 版本提示
- 有新版本时，**顶部栏应用图标旁**出现更新按钮：有更新＝上箭头 + 角标（tooltip 带版本号）；
  下载中＝环形进度；下载完成＝重启图标 + 绿色角标。点击弹出更新卡片。
- 不占用底部状态栏与 DockBar 底部：更新是应用级信息，语义上应贴在应用身份（顶部栏图标）旁。
- **提示只有这一处**；Settings 面板既有布局、Settings 按钮样式、状态栏与 DockBar 均不因本需求改动。
- About 页展示当前版本、新版本号与 release notes。
- 用户可「跳过此版本」：被跳过的版本不再出现 DockBar 更新按钮；更新的版本出现时重新提示；手动检查不受影响。

### R4 下载与安装
- 下载与安装分离：下载完成后不自动重启，由用户触发「重启以更新」。
- 签名校验失败绝不安装，且不可重试。
- 重启前若存在活跃终端 / Agent 会话，必须二次确认（列出数量）。
- 安装前先走后台关闭清理（PTY / 远程终端 / watcher / LSP / HTTP / team），因为 Windows 安装器会立刻结束进程。
- 清理之后安装失败：仍重启回旧版本，不允许停在后台已被拆除的半死状态。

### R5 安装形态差异
- macOS `.app`、Windows NSIS、Linux AppImage：原地升级。
- Linux `.deb`（包管理器托管）：只提示，按钮改为「打开 Release 页」。

## 约束

- 遵守仓库红线：Event 名单一常量源（红线 5）、Command 层极薄（6）、`mod.rs` 极薄（9）、
  平台差异落在 `platform/`（10）、前端不维护后端状态的影子副本（17）、IPC 载荷 ≤ 2MB（4）。
- 前端**不开放** `updater:*` capability，所有操作走自定义 Rust 命令（最小权限）。
- TDD：纯函数（状态机、节流、展示策略、安装模式判定）100% 覆盖；manager 用假网关测核心路径。
- 不引入新的网络依赖：下载与验签交给 `tauri-plugin-updater`。

## 已做的决策（可在 review 时推翻）

| 决策 | 取值 | 理由 |
| --- | --- | --- |
| 清单地址 | `releases/latest/download/latest.json` | 走 CDN 的静态文件，不占 GitHub REST API 每小时 60 次的配额 |
| 启动延迟 / 检查周期 | 10s / 6h | 避开启动高峰；桌面应用常连开数天 |
| 不拆父子任务 | 单任务分阶段 | 发布侧没有客户端就无法端到端验收，客户端没有清单也跑不通，拆开反而无法独立验收 |
| beta 渠道 / 镜像源 | 不做（YAGNI） | 设计上留了网关注入点，届时只加配置或新的网关实现 |
| Windows 安装模式 | `passive` | 有进度条、无需交互 |

## Acceptance Criteria

- [ ] tag 发布后 Release 含 `latest.json` 与 macOS / Windows / Linux(AppImage) 三个平台的更新包和 `.sig`。
- [ ] 当前版本 < 远端版本：启动约 10s 后**顶部栏应用图标旁**出现更新按钮，tooltip 含 `vX.Y.Z`；
      About 页显示 release notes。底部状态栏与 DockBar 不出现任何更新元素。
- [ ] 当前版本 = 远端版本：About 手动检查显示「已是最新」，顶部栏无更新按钮。
- [ ] 顶部栏更新按钮可点击（不被窗口拖拽吞掉），在项目视图 / 设置视图下均可见。
- [ ] 断网时自动检查无任何提示；手动检查显示可重试的错误。
- [ ] 跳过 vX.Y.Z 后顶部栏更新按钮消失；发布 vX.Y.Z+1 后重新出现。
- [ ] 下载过程显示进度，完成后显示「重启以更新」；重复点击不会触发并发下载。
- [ ] 有活跃会话时点「重启以更新」会先弹确认；确认后应用以新版本重启，会话按既有恢复机制恢复。
- [ ] 篡改更新包（或用错误的公钥）时安装被拒绝，显示不可重试的错误。
- [ ] `.deb` 安装的应用只显示「打开 Release 页」，不出现下载按钮。
- [ ] macOS（Apple Silicon）、Windows、Linux AppImage 各完成一次真实的 N → N+1 端到端升级。
- [ ] `pnpm check:quick` 通过；`cargo test updater` 与前端 updater 相关测试通过。
- [ ] 引导版本的 Release notes 写明「本版本需手动安装一次，此后支持应用内更新」。
