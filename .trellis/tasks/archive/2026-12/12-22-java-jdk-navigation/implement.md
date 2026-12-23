# Implement：Java JDK 外部源码 URI 身份

## 顺序

1. **Red：workspace symbol domain** — 在 Rust LSP domain 为 workspace symbol response/URI 上限、空 query、无 range、超 2 MiB 写纯函数测试，确认失败；同步为 lspApi wrapper 建参数/DTO 测试。
2. **Green：专用 command** — 实现 manager/command/API：请求 `workspace/symbol`、预算检查、提取至多 64 个 distinct URI、记录 preauth、返回 `{symbols,truncated}`；注册 command。
3. **Red：JDT 映射** — 为 JDK archive leaf 的 simple-name 查询、FileRef exact match、0/多义候选、唯一匹配写 virtualUri 写测试并确认失败。
4. **Green：打开与身份** — External Libraries 在打开 JDK leaf 前用专用查询解析 URI；将 virtualUri 贯穿 `openExternalReadOnlyFile`、已有 tab 补充路径、FileViewer 投影。
5. **Editor URI 收口** — 抽纯 resolver；`useLspClient`、link highlight、`useLspNavigation` 共用它；JDT display-only 返回无 URI，不 acquire/claim/probe。
6. **单文件回归** — 执行新增/相关 Vitest 与定向 `cargo test`（该阶段只观察红绿，不跑全量门禁）。手动/集成检查 jdtls 对外部 JDK 类型的 workspace-symbol 响应 URI 是否唯一对应。
7. **回写 spec** — 更新 `.trellis/spec/backend/lsp-domain.md` 的 workspace-symbol/preauth 语义及 frontend 导航/JDT URI 契约。
8. **收尾** — 按根 `AGENTS.md` 只跑一次 `pnpm check:quick`；检查 `git diff` 与 IPC/红线 4/5/8/14/15。

## 风险门

如果实测 jdtls 的 `workspace/symbol` 不返回可与 JDK archive leaf 精确匹配的原始 URI，停在规划复核点：不要放宽 FileRef 匹配或构造伪 URI；补充 jdtls 权威 URI 查询设计和证据后再继续。
