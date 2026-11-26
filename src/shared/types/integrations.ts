/**
 * 外部 Provider 的连接状态（Settings → Integrations 与 Tasks 共用）。
 *
 * # 为什么没有 token 字段
 *
 * Linear 的 API Key 只存在后端 OS keychain 里。这个类型是**跨 IPC 的形状**，它一旦出现
 * `token` / `apiKey` 字段，前端就必然有人去渲染它、存进 store、写进日志。所以契约层就
 * 不提供那个字段 —— 想泄漏得先改类型。
 *
 * # 为什么这里只有类型，没有 `providerStatusOf`
 *
 * `src/shared/types/` 是**类型目录**，而护栏 `check_frontend_resource_mirror` 把这个前缀
 * 整块列为豁免集。把运行时逻辑（状态归一化）放进来，等于把它放进护栏盲区 —— 下次这里
 * 长出「我记着后端给了什么」的影子状态不会被拦。归一化函数住在
 * `@/shared/utils/providerStatus`。
 */

/** 连接状态（与 Rust `IntegrationState` 同形，serde tag = `kind`）。 */
export type IntegrationState =
  | { kind: 'notConfigured'; message: string }
  | { kind: 'connected'; accountLabel?: string }
  | { kind: 'invalid'; message: string }
  | { kind: 'error'; message: string };

/** Provider 在 UI 里的统一状态（探测中/已连接/不可用等）。 */
export type ProviderStatus =
  | { status: 'checking'; reason: string }
  | { status: 'ready'; detail: string | null }
  | { status: 'blocked'; reason: string };
