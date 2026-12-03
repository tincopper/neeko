# 设计：应用内版本更新

## 1. 第一性原理

- **版本提示** = 本地版本（`package_info().version`，来源 `tauri.conf.json`）与远端清单 `version` 做一次 semver 比较。
- **版本更新** = 一条信任链：取清单 → 下载字节 → 用编译进应用的公钥做 minisign 验签 → 替换安装 → 重启。TLS 不够，必须离线签名。
- **提示与安装是两种能力**：提示所有安装形态都能做；安装取决于包形态（`.deb` 归包管理器管）。
- **下载与安装分离**：下载完的字节留在内存（几十 MB 量级），由用户选择重启时机。
- **安装会打断工作**：Windows NSIS 安装时直接结束进程 ⇒ 关闭清理必须在安装**之前**执行。

## 2. 状态机（后端唯一权威）

```
Idle ─BeginCheck→ Checking ─┬─NotFound────→ UpToDate
 ▲  (UpToDate/Unsupported/   ├─Unsupported─→ Unsupported
 │   Available/Failed 同样    ├─Found───────→ Available{release, installMode}
 │   可 BeginCheck)           └─Fail────────→ Failed{message, retryable}
Available(InPlace) ─BeginDownload→ Downloading{downloaded,total} ─Downloaded→ Ready
Downloading ─Progress→ Downloading      Downloading ─Fail→ Failed
Ready ─BeginInstall→ Installing ─Fail→ Failed
```

- `transition(&status, action) -> Result<status, InvalidTransition>` 是纯函数；非法转移
  （Checking 时再 check、Manual 模式下载、未 Ready 就安装）即单飞防护，命令层得到 `Busy` 错误。
- 前端只持有最新快照：事件推送整体替换，挂载时读一次 `updater_get_status` 兜住订阅前的事件（红线 17）。

## 3. 模块边界

```
src-tauri/src/updater/
  types.rs     ReleaseInfo / UpdateStatus / InstallMode / GatewayError / RELEASES_BASE_URL
  machine.rs   纯状态机
  progress.rs  ProgressThrottle（百分比变化 && ≥150ms；100% 必达；总量未知时只按时间）
  gateway.rs   trait UpdateGateway / PendingUpdate + TauriGateway / TauriPending（包装插件）
  manager.rs   UpdaterManager<G: UpdateGateway>：编排 + StatusSink 广播；std Mutex 不跨 await
  events.rs    UPDATER_STATUS_EVENT = "updater://status" + TauriStatusSink
  commands.rs  updater_get_status / updater_check / updater_download / updater_install_and_restart
  mod.rs       仅 mod + pub use；pub type AppUpdater = UpdaterManager<TauriGateway>
src-tauri/src/platform/updater/   install_mode()：linux 看 APPIMAGE 环境变量，其余 InPlace

src/features/updater/
  types.ts                 与后端 serde 对齐（tag = "kind"，camelCase）
  api/updaterApi.ts        invoke 包装
  model/notifyPolicy.ts    shouldShowIndicator / downloadPercent（纯）
  hooks/useUpdater.ts      快照订阅 + 操作
  hooks/useAutoUpdateCheck.ts  10s 启动延迟 + 6h 周期，静默失败
  components/UpdateTitleButton.tsx（顶部栏应用图标旁 + 弹出卡片）、UpdateSection.tsx（About 页）
  index.ts                 barrel
src/shared/events.ts       UPDATER_STATUS_EVENT
```

### 依赖方向（低耦合）

- `UpdaterManager` 只依赖 `UpdateGateway` / `PendingUpdate` / `StatusSink` 三个 trait；生产注入
  `TauriGateway` + `TauriStatusSink`，测试注入 Fake。泛型静态分发，无 `dyn` 网关。
- 安装前清理以闭包注入 `install(prepare)`；manager 不认识 `AppStateWrapper`。
- 展示偏好（自动检查开关、跳过的版本）属于前端：settings 存储，经组合根以参数传入 updater feature；
  后端不感知偏好，只提供机制。
- 平台差异只在 `platform/updater/`（红线 10），通用模块零 `#[cfg]`。

### 入口选址：顶部栏应用图标旁

顶部栏是唯一的「应用级」区域（应用图标、全局动作），与所有视图常驻无关；更新入口表达的是
「这个应用有新版本」，放在应用身份旁边语义最直接，也不必与工作区级信息（状态栏）或项目级操作
（DockBar 底部）混在一起。

落点：`src/layout/TitleBar.tsx` 新增 `leftActions?: React.ReactNode`，渲染在应用图标容器**右侧并列**；
`src/app/shell/AppShell.tsx` 传入 `<UpdateTitleButton />`（`src/features/updater/components/`）。

依据：

- layout 层不得 import 业务域（`TitleBar` 现有 `actions` 已是注入式）：新增 `leftActions` 与既有模式同形，
  `layout/` 保持零业务依赖。
- **drag region 硬约束**：图标容器带 `data-tauri-drag-region`，按钮必须与它**并列**、不能作为其子元素 ——
  否则点击会被 Tauri 当作拖动窗口吞掉。实施时 `TitleBar` 左侧结构为「图标容器（drag）+ `leftActions`」。
- `UpdateTitleButton` 自订阅 `useUpdater()`；`TitleBarProps` 只多一个可选 `ReactNode`，既有调用方零改动。
- `UpdateSection`（About 页）与它消费同一份后端快照，**不各自记账**（红线 17）。

**改动范围收敛**：只在顶部栏新增一个更新入口；**不改** Settings 面板既有布局、Settings 按钮样式、
底部状态栏与 DockBar 底部按钮簇。提示只在这一处出现（不在 Settings 导航的 About 项上加第二处红点）。
About 页仅在原有内容下方新增 Updates 区块，属本需求自身的入口，不是对既有样式的改动。

弹出卡片锚定在更新按钮下方、左对齐（顶部栏高度 32px，卡片 `top: 32px` + 8px 间距），宽度约 320px。

## 4. 契约

### 4.1 命令

| 命令 | 返回 | 说明 |
| --- | --- | --- |
| `updater_get_status` | `UpdateStatus` | 只读快照 |
| `updater_check` | `Result<UpdateStatus>` | 并发时 `Busy` |
| `updater_download` | `Result<UpdateStatus>` | 仅 `Available + InPlace` |
| `updater_install_and_restart` | `Result<()>`（成功不返回） | 仅 `Ready`；清理后失败也重启 |

### 4.2 事件

`updater://status`，载荷 `UpdateStatus`，名字双端常量（红线 5；opaque，不插值）。

### 4.3 错误分类（`GatewayError`，按调用方怎么处理分类）

| 变体 | 来源（插件错误） | 处理 |
| --- | --- | --- |
| `TargetUnsupported` | `TargetNotFound` / `TargetsNotFound` | → `Unsupported` 状态，非错误 |
| `Transient` | `Reqwest` / `ReleaseNotFound`（发布中 404） | `Failed{retryable: true}` |
| `Integrity` | `Minisign` / `Base64` / `SignatureUtf8` | `Failed{retryable: false}`，绝不安装 |
| `Other` | 其余（含插件新增变体） | `Failed{retryable: false}` |

插件错误变体名以 `Cargo.lock` 锁定的版本为准，实施时核对。`UpdaterError → AppError` 映射到
`common/error.rs` 已有的通用变体。

### 4.4 配置

- `tauri.conf.json`：`bundle.createUpdaterArtifacts: true`；`plugins.updater.{pubkey, endpoints, windows.installMode: "passive"}`。
- `endpoints`：`https://github.com/tincopper/neeko/releases/latest/download/latest.json`。
- CI：`TAURI_SIGNING_PRIVATE_KEY` / `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`；`tauri-action` 默认 `includeUpdaterJson`。
- settings 新增 `autoCheckUpdates: boolean`（默认 true）、`skippedUpdateVersion: string | null`。

## 5. 关闭 / 重启协议改动

- `AppStateWrapper::shutdown_background_and_exit` 拆出 `shutdown_background()`（只清理不退出），
  原函数 = `shutdown_background()` + 退出。
- `live_sessions.begin_shutdown()` 及清理链必须**幂等**：`app.restart()` 会让窗口 `Destroyed`
  再进一次 `shutdown_background_and_exit`。
- 「退出中」标志保证清理不会把会话的持久化行删掉 ⇒ 新版本启动后会话按既有机制恢复。
- 机制详见 `.trellis/spec/backend/window-lifecycle.md`，实施时同步更新该 spec。

## 6. 取舍

| 选项 | 取 | 舍 | 理由 |
| --- | --- | --- | --- |
| 清单来源 | 静态 `latest.json` | GitHub REST API | 无配额限制、插件原生支持 |
| 验签 | 插件内置 minisign | 自研 | 信任链不自造 |
| 前端权限 | 自定义命令 | `updater:default` | 最小权限；安装前必须经后端清理 |
| 网关抽象 | trait + 泛型 | 直接调用插件 | manager 需要可测；外部 IO 必须隔离 |
| 下载产物存放 | 内存 | 临时文件 | 体积可控；省去落盘清理与路径安全问题 |
| `.deb` | 仅提示 | pkexec 提权安装 | 插件对 deb 的支持依版本而定；提权交互风险高 |

## 7. 扩展点（只加代码或配置）

- 镜像 / 备用源：`endpoints` 追加 URL（插件按顺序回退）。
- beta 渠道：新建一个指定 endpoints 的 `TauriGateway` 实例。
- 自建更新服务：新增 `impl UpdateGateway`。
- 新的包形态：`InstallMode` 新增变体 + `platform/updater/<os>.rs`（`match` 在编译期强制处理）。
- 新的 UI 入口：组件只消费 `useUpdater()`。

## 8. 回滚

- 客户端：去掉插件注册与 4 个命令即可，状态机等纯模块无副作用。
- 发布侧：`createUpdaterArtifacts` 置 false 后 Release 不再产出 `latest.json`，老客户端检查返回
  `Transient`（静默）。
- 密钥泄露：轮换密钥意味着旧客户端无法验签新包 ⇒ 需要再出一个手动安装的引导版本。**私钥与口令须离线备份。**
