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
