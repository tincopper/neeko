/**
 * Provider 状态归一化：`IntegrationState` → `ProviderStatus`（**唯一实现**）。
 *
 * # 为什么在 `shared/utils` 而不是 `shared/types`
 *
 * `shared/types/` 是类型目录，而护栏 `check_frontend_resource_mirror` 把它整块列为
 * 影子副本判据的豁免前缀。运行时逻辑放进那里 = 放进护栏盲区。
 *
 * # 为什么入参是 `unknown`
 *
 * 命令未注册（旧版后端）或响应畸形时，IPC 会给出 `undefined` / 未知 `kind`。那种情况下
 * 页面必须渲染「不可用 + 原因」，而不是在 `undefined.kind` 上抛错把整页打白。收宽入参
 * 让这条容错住在**一个**地方，而不是每个消费者各写一遍 `?.`。
 */
import type { IntegrationState, ProviderStatus } from '@/shared/types';

/** 无法归因时的兜底文案（不是「加载失败」—— 那时我们还不知道后端说了什么）。 */
const UNKNOWN_STATUS_REASON = 'Provider status is unavailable';

/**
 * `IntegrationState` → `ProviderStatus`。
 *
 * `connected` 的 `accountLabel` 只作展示名：拿不到就退回 `null`（徽标显示 "Connected"），
 * 不把缺失的展示名当成错误 —— 连接本身是成功的。
 */
export function providerStatusOf(state: IntegrationState | unknown): ProviderStatus {
  const kind = (state as { kind?: unknown } | null | undefined)?.kind;
  switch (kind) {
    case 'connected': {
      const label = (state as { accountLabel?: unknown }).accountLabel;
      return { status: 'ready', detail: typeof label === 'string' ? label : null };
    }
    case 'notConfigured':
    case 'invalid':
    case 'error': {
      const message = (state as { message?: unknown }).message;
      return {
        status: 'blocked',
        reason: typeof message === 'string' ? message : UNKNOWN_STATUS_REASON,
      };
    }
    default:
      return { status: 'blocked', reason: UNKNOWN_STATUS_REASON };
  }
}
