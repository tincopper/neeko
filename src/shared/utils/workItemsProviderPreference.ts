import { createBooleanPreference } from './booleanPreference';

/**
 * GitHub PR 来源开关的偏好（design §8.3：默认**关闭**）。
 *
 * Settings 与 Tasks **两个域**消费同一份偏好，所以它必须住在 `shared/`：只存
 * `true` / `false`，默认 `false`；存储不可用时读回 `false`、写入静默失败。
 * 读写实现与订阅机制见 `utils/booleanPreference` / `hooks/useBooleanPreference`。
 */
export const PROVIDER_STORAGE_KEY = 'neeko.work-items.githubProvider';

/** Settings 与 Tasks 共用的唯一偏好实例（读写同一把 key）。 */
export const githubProviderPreference = createBooleanPreference(PROVIDER_STORAGE_KEY);
