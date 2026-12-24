import type { ProjectId } from '@/shared/utils/workspaceRef';

import { cancelTranslationRun, runTranslationOnce } from '../api/translationApi';

import type { AbortSignalLike, TranslationTurn } from './pipeline';

export interface TauriTurnOptions {
  agentId: string;
  projectId: ProjectId;
  modelId?: string | null;
  /** turn 失败/中止时的错误信息挂载点（可观测） */
  onError?: (message: string) => void;
}

function newRunId(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  return `run_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
}

/**
 * 生产 TranslationTurn：`translation_run_once` 一次性请求（一次性完整文本返回），
 * `signal.aborted` 触发 `translation_cancel(runId)` 并立即 reject；不订阅事件。
 */
export function createTauriTurn(options: TauriTurnOptions): TranslationTurn {
  return {
    run(prompt: string, signal: AbortSignalLike): Promise<string> {
      if (signal.aborted) return Promise.reject(new Error('translation aborted'));
      const runId = newRunId();

      return new Promise<string>((resolve, reject) => {
        let settled = false;
        let abortTimer: ReturnType<typeof setInterval> | null = null;

        const cleanup = () => {
          if (abortTimer !== null) {
            clearInterval(abortTimer);
            abortTimer = null;
          }
        };
        const settleResolve = (text: string) => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve(text);
        };
        const settleReject = (error: unknown) => {
          if (settled) return;
          settled = true;
          cleanup();
          const message = error instanceof Error ? error.message : String(error);
          options.onError?.(message);
          reject(error instanceof Error ? error : new Error(message));
        };
        const abort = () => {
          if (settled) return;
          settled = true;
          cleanup();
          void cancelTranslationRun(runId).catch(() => {});
          reject(new Error('translation aborted'));
        };

        void runTranslationOnce(
          {
            agentId: options.agentId,
            projectId: options.projectId,
            prompt,
            ...(options.modelId ? { modelId: options.modelId } : {}),
          },
          runId,
        ).then(
          (text) => settleResolve(text),
          (error) => {
            if (signal.aborted) abort();
            else settleReject(error);
          },
        );

        abortTimer = setInterval(() => {
          if (signal.aborted) abort();
        }, 200);
        if (signal.aborted) abort();
      });
    },
  };
}
