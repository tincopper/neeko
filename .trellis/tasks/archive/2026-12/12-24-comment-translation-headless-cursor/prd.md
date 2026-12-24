# 优化注释翻译：无会话运行与光标定位修复

> 父任务。汇总需求集、任务地图、跨子任务验收标准；子任务独立实现、独立验收、独立归档。

## 背景

`12-23-comment-translation-ux` 完成渐进翻译、缓存恢复、失败诊断与选区翻译后，用户反馈两处体验问题：

1. 当前翻译走会话型 `AgentAdapter`（`translation_stream`），且 `tauriTurn.ts` 在每次批次 `run()` 内都调用 `startTranslation` —— **每一个翻译批次都新建一个 agent 会话**（`pi`/ACP 还每批新起进程）。`tr_` 临时标记只免了 Neeko 的 resume cursor 与侧栏登记，agent 原生会话照样落盘（History 堆积），CLI 自身 hook 插件照样向 Neeko 上报并触发系统通知（`tr_`/`cwd` 归属后 `instance_id = "cli:..."` 永远匹配不到 `visible_session()`，焦点抑制失效）。OpenCode 还会为每个临时会话额外发一次 AI 起标题请求。
2. `below` 译文块挂载在 `entry.to`（`\n` 之前）且 `side` 默认 `0`，把行尾劈开并多出一个只含 `\n` 的空 `.cm-line`，光标在 `entry.to` 时 `coordsAtPos(±1)` 返回 `null`（光标不渲染、滚动失效、点击落点错乱）；叠加垂直 margin、缺失 `estimatedHeight`/`lineBreaks` 与不触发 `requestMeasure`，流式翻译时视口/光标视觉位置跳动。

## 子任务地图

- `12-24-comment-translation-headless`（[1/2] 无会话注释翻译与 hook 静音）：
  有原生无会话能力的 CLI（Claude Code / Pi / Codex）改走 `core::exec` 一次性 headless 子进程；OpenCode 保留 Serve 通道但加「固定标记 + 服务端 hook 静音 + 权限拒绝 + 用完即 DELETE + History 扫描过滤」；加 `NEEKO_HOOK_SILENT` 环境变量与 shim 顶部拦截；自定义无 headless profile 的 chat agent 回退会话模式但强制 hook 静音。
- `12-24-comment-translation-cursor`（[2/2] 修复注释译文块导致的光标定位错乱）：
  块装饰改为吸附行尾 + `side: 1`；块根去垂直 margin 改内层容器；补 `estimatedHeight`/`lineBreaks` 与 `requestMeasure`；inline 译文压成单行。

两个子任务代码面基本不相交（仅共享 `.trellis/spec/frontend/comment-translation.md` 文档，分别写不同小节），无实现依赖顺序。

## 跨子任务约束

- 严格遵守 `AGENTS.md` / `src/AGENTS.md` / `src-tauri/AGENTS.md`：命令只走 `core::exec` / `common::executor`（红线 1）、Local shell 按平台（红线 2，优先 argv 直传不走 shell）、阻塞 I/O 包 `spawn_blocking`（红线 3）、Event 名单一常量源（红线 5）、Command 层极薄逻辑落 service（红线 6）、`mod.rs` 只声明 + `pub use`（红线 9）、组件/hook 文件 ≤300 行 ratchet。
- TDD：先写失败测试确认 Red → 实现确认 Green → 关键修复做变异验证；纯函数直接断言覆盖正常/边界/错误。
- 译文只进 CodeMirror `StateField` 装饰层，**不修改文档字节**，不把译文塞进 `extensions` 依赖（避免 reconfigure 丢 lint）。
- 每子任务收尾跑 `pnpm check:quick`；改动 `.rs` 的子任务额外跑相关 `cargo test`（`check:quick` 不覆盖 Rust 单测）。

## 跨子任务验收标准

- [ ] 子任务 1 与 2 均独立完成、测试通过、spec 同步并归档。
- [ ] 用 Claude Code / Pi / Codex 翻译时：agent 原生会话目录无新增会话文件，Neeko 通知中心无 hook 通知，History 无新增会话记录。
- [ ] 用 OpenCode 翻译时：不产生 hook 通知，结束后临时 session 被删除且带标记会话不出现在 History（含模拟崩溃未删除时的扫描过滤）。
- [ ] 运行中停止/取消、切 tab/文档变化能取消在途翻译（子进程被杀 / OpenCode session 被 abort + DELETE），不卡死后续翻译。
- [ ] `below` 默认模式下翻译与渐进 pending 替换期间，原文行不被劈开、无多余空行、光标位置稳定且 `coordsAtPos` 不返回 `null`（覆盖 LF / CRLF / 末行无换行）。
