import { useRef } from 'react';

import type { TurnSettlement } from '../types';

/**
 * 生命周期 / 话轮流在 coordinator 创建之前就要拿到的两个动作。
 *
 * 两者与 coordinator 的创建顺序是反的（生命周期 hook 在前），所以用 ref 在
 * **调用时**读最新动作，而不是把 render 值捕获进依赖。
 */
export interface QueueActionsSink {
  onTurnSettled: (reason: TurnSettlement) => void;
  onTurnFailed: (reason: string) => void;
  onSessionInvalidated: () => void;
}

/** 占位 sink：coordinator 尚未创建（首帧）时的安全默认值。 */
export const NOOP_QUEUE_ACTIONS: QueueActionsSink = {
  onTurnSettled: () => undefined,
  onTurnFailed: () => undefined,
  onSessionInvalidated: () => undefined,
};

/** 返回 ref 本体（调用点只读其 `.current`）。 */
export function useQueueSink(): React.MutableRefObject<QueueActionsSink> {
  return useRef<QueueActionsSink>(NOOP_QUEUE_ACTIONS);
}
