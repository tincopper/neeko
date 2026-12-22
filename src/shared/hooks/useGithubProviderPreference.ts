import { githubProviderPreference } from '@/shared/utils/workItemsProviderPreference';

import { createBooleanPreferenceHook } from './useBooleanPreference';

/**
 * GitHub PR 来源偏好的共享订阅（Settings 与 Tasks 共用）。
 *
 * 形状与 `useTasksMaximizedPreference` 同构：两者都是 `createBooleanPreferenceHook`
 * 的实例，差异只有 key 与对外的字段名。`enabled` / `setEnabled` 是本域的公开 API，
 * 改名要同步 `useGithubPrs` 与 `useIntegrations` 两个消费点。
 */
const useGithubProvider = createBooleanPreferenceHook(githubProviderPreference);

export function useGithubProviderPreference(): {
  enabled: boolean;
  setEnabled: (enabled: boolean) => void;
} {
  const { value, setValue } = useGithubProvider();
  return { enabled: value, setEnabled: setValue };
}
