import type { Dispatch, SetStateAction } from 'react';
import { useCallback, useState } from 'react';

import { renameDraftCommit } from '@/shared/utils/renameDraft';

export interface InlineRename {
  /** `null` = 不在编辑态。编辑态的生命周期就是那个输入框的挂载期。 */
  draft: string | null;
  /** 受控输入框的 `onChange`（键入即改草稿）。 */
  setDraft: Dispatch<SetStateAction<string | null>>;
  /** 进入编辑态：草稿初值 = 当前名字。 */
  start: () => void;
  /** 放弃编辑（不改名字）。 */
  cancel: () => void;
  /** 提交：裁空白 + 没改则不发请求（判据见 `renameDraftCommit`）。 */
  commit: () => void;
}

/**
 * 行内改名的**草稿状态机**（会话行 / 团队列表行 / 团队面板头共用一份）。
 *
 * 三处各写一遍 `useState<string | null>` + start/cancel/commit 看起来只是样板，但「什么时候
 * 进编辑态、什么时候清空、提交前要不要发请求」是同一条状态机：某处漏掉一次 `setDraft(null)`
 * 的表现是「改完名字后那一行永远停在输入框里」。
 *
 * **提交不要在 `setState` 的 updater 里做**：StrictMode 会重放 updater，那里的一次
 * `onCommit` 就是两次 IPC（同 `useTagGroupCrud` 把处理器与草稿解耦的理由）。
 *
 * @param current 当前名字（提交判据的对照值）。
 * @param onCommit 真正落地（IPC / store 写）。只有在「裁过空白、且真的变了」时才会被调用。
 */
export function useInlineRename(current: string, onCommit: (next: string) => void): InlineRename {
  const [draft, setDraft] = useState<string | null>(null);

  const start = useCallback(() => setDraft(current), [current]);
  const cancel = useCallback(() => setDraft(null), []);
  const commit = useCallback(() => {
    if (draft === null) return;
    const next = renameDraftCommit(draft, current);
    // 先落状态再落地：改名失败时行也不该卡在输入框里（失败提示是调用方的职责）。
    setDraft(null);
    if (next === null) return;
    onCommit(next);
  }, [draft, current, onCommit]);

  return { draft, setDraft, start, cancel, commit };
}
