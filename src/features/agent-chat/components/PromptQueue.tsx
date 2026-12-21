import { X } from 'lucide-react';
import { memo } from 'react';

import type { AgentChatQueuedPrompt } from '@/shared/types/tab';

interface PromptQueueProps {
  items: AgentChatQueuedPrompt[];
  onRemove: (id: string) => void;
  /** 显式继续：把 `paused` 项放回 FIFO（有 paused 项时才渲染按钮）。 */
  onContinue: () => void;
  /** 失败 prompt 重试（沿用原内容，使用当前选中的模型）。 */
  onRetry: (id: string) => void;
}

const STATUS_LABEL: Record<AgentChatQueuedPrompt['status'], string> = {
  queued: 'Queued',
  paused: 'Paused',
  failed: 'Failed',
};

/**
 * Prompt 队列（composer 上方的可见列表）。
 *
 * 它只渲染**投递意图**：序号、截断文本、状态、失败原因、删除按钮。队列本身
 * 归 tab data（`useCommandQueue`），消费归 `useQueueCoordinator` —— 这里没有任何
 * 状态，因此切 tab / 重挂载后同一份数据仍能原样显示。
 */
const PromptQueue = memo(function PromptQueue({
  items,
  onRemove,
  onContinue,
  onRetry,
}: PromptQueueProps) {
  if (items.length === 0) return null;
  const hasPaused = items.some((item) => item.status === 'paused');

  return (
    <div className="prompt-queue" data-testid="prompt-queue">
      <div className="prompt-queue-head">
        <span className="prompt-queue-title">{items.length} queued</span>
        {hasPaused && (
          <button type="button" className="prompt-queue-continue" onClick={onContinue}>
            Continue
          </button>
        )}
      </div>
      <ul className="prompt-queue-list">
        {items.map((item, index) => (
          <li
            key={item.id}
            className={`prompt-queue-item is-${item.status}`}
            data-status={item.status}
          >
            <span className="prompt-queue-index">{index + 1}</span>
            <span className="prompt-queue-text" title={item.text}>
              {item.text}
            </span>
            <span className="prompt-queue-status">{STATUS_LABEL[item.status]}</span>
            {item.status === 'failed' && (
              <button
                type="button"
                className="prompt-queue-retry"
                aria-label={`Retry prompt: ${item.text}`}
                onClick={() => onRetry(item.id)}
              >
                Retry
              </button>
            )}
            <button
              type="button"
              className="prompt-queue-remove"
              aria-label={`Remove queued prompt: ${item.text}`}
              onClick={() => onRemove(item.id)}
            >
              <X size={12} />
            </button>
            {item.error && <span className="prompt-queue-error">{item.error}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
});

export default PromptQueue;
