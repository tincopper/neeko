import { localStorageOrNull, type PreferenceStorage } from './preferenceStorage';

/**
 * 一个**布尔偏好**的读写（key + 严格解析 + 容错），不含任何 React。
 *
 * # 为什么是工厂而不是每个偏好各写一遍
 *
 * `workItemsProviderPreference` 与 `tasksMaximizedPreference` 曾经是两份逐行相同的
 * parse / read / write，差异只有 key。收敛成工厂后，「只认精确 `'true'`」与
 * 「读/写失败静默」这两条判据只有一份 —— 改一处就是改全部。
 *
 * # 两条判据（各自对应一个已踩过的坑）
 *
 * 1. **只认精确 `'true'`**：`'1'` / `'TRUE'` / `'yes'` / 垃圾值一律回落关闭。
 *    宽松解析会让「手改过一次 localStorage」变成静默开启一个外部依赖。
 * 2. **读失败 / 写失败都不抛**：隐私模式下 `getItem` 与 `setItem` 都可能抛
 *    （`SecurityError` / `QuotaExceededError`）。一次偏好读不到只是回到默认，
 *    一次写不上不该让开关这个动作报错。
 */
export interface BooleanPreference {
  /** localStorage 键（带 `neeko.` 域前缀，避免与别的面板撞键）。 */
  readonly storageKey: string;
  /** 读；`storage` 省略时取 `window.localStorage`。不可用 / 抛错 → `false`。 */
  read(storage?: PreferenceStorage | null): boolean;
  /** 写；`storage` 省略时取 `window.localStorage`。不可用 / 抛错 → 静默。 */
  write(value: boolean, storage?: PreferenceStorage | null): void;
}

/** 只有精确的 `'true'` 才算开启。 */
function parseBoolean(raw: string | null): boolean {
  return raw === 'true';
}

/** 造一个布尔偏好：key 是唯一差异，其余行为全仓共用。 */
export function createBooleanPreference(storageKey: string): BooleanPreference {
  return {
    storageKey,

    read(storage = localStorageOrNull()) {
      if (storage === null) return false;
      try {
        return parseBoolean(storage.getItem(storageKey));
      } catch {
        // 隐私模式下 `getItem` 也可能抛（SecurityError）：读不到只是回到默认。
        return false;
      }
    },

    write(value, storage = localStorageOrNull()) {
      if (storage === null) return;
      try {
        storage.setItem(storageKey, value ? 'true' : 'false');
      } catch {
        // 配额耗尽 / 被禁用：忽略。下一次切换会再试一次。
      }
    },
  };
}
