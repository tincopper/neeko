/**
 * `localStorage` 的**安全访问层**（全仓唯一入口）。
 *
 * 为什么单独成文件：`localStorage` 在隐私模式 / 被策略禁用时**取属性本身就抛**
 * （不是返回 `null`），所以任何「读一次偏好」的代码都得先过这一层。它曾经住在
 * `workItemsProviderPreference.ts` 里（名字带 provider），却被 `viewPreference` /
 * `tasksMaximizedPreference` 两处 re-export —— 一个通用 helper 有三条导出路径，
 * 消费方分不清哪条是正的，而 `PreferenceStorage` / `ViewStorage` 两份逐字相同的接口
 * 更是同一事实的两个表示点。
 */

/**
 * 偏好存储的最小接口：只要 `getItem` / `setItem` 两件事。
 *
 * 不用 `Storage`：那会逼测试实现 `clear` / `key` / `length` / `removeItem` 一整套无关接口。
 */
export interface PreferenceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/**
 * 拿到 `window.localStorage`，拿不到给 `null`。
 *
 * 必须包 `try`：Safari 隐私模式下读这个属性本身就抛 `SecurityError`，
 * 而 `typeof window.localStorage === 'undefined'` 这种探测在抛错时根本走不到。
 */
export function localStorageOrNull(): PreferenceStorage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
