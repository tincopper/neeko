import { memo } from 'react';

interface RestoreBannerProps {
  /** 恢复进行中：显示进行中文案（此时 composer 被它替代）。 */
  restoring: boolean;
  /** 恢复失败原因；`null` = 无错误。 */
  error: string | null;
  /**
   * 重试当前恢复目标。允许返回 promise：重试是 fire-and-forget，失败会经
   * `restoreError` 回到这里，本组件不 await 它。
   */
  onRetry: () => void | Promise<void>;
}

/**
 * 会话恢复的可见状态条。
 *
 * 恢复是**两阶段提交**（历史 + 原生 resume），期间 agent 会话并不存在 —— 让用户
 * 在 composer 里敲字只会发到一个还没有身份的地址上。所以恢复中用它**替代**
 * composer（草稿持久化在 tab data 的 `composerDoc`，不会丢）。
 *
 * 失败时它留在 composer 上方：tab 上的恢复目标**没有被清除**（见 `useChatRestore`），
 * 点 Retry 就能重跑同一目标，而不是让用户去历史列表里再找一次。
 */
const RestoreBanner = memo(function RestoreBanner({
  restoring,
  error,
  onRetry,
}: RestoreBannerProps) {
  if (restoring) {
    return (
      <div className="restore-banner" data-testid="restore-banner">
        <span className="restore-banner-text">正在恢复会话…</span>
      </div>
    );
  }
  if (!error) return null;
  return (
    <div className="restore-banner restore-banner-error" data-testid="restore-banner" role="alert">
      <span className="restore-banner-text">⚠ 恢复会话失败: {error}</span>
      <button type="button" className="restore-retry" onClick={onRetry}>
        Retry
      </button>
    </div>
  );
});

export default RestoreBanner;
