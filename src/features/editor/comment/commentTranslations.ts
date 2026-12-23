/**
 * 译文数据层（CodeMirror `StateField` + `StateEffect`）。
 *
 * 译文是高频活数据，不能进入 `extensions` 依赖（extensions 身份变化会触发 reconfigure，
 * 丢弃 lint 等惰性安装的扩展）。模块级 StateField 值跨 reconfigure 保留，StateEffect 是唯一写入口。
 */
import { StateEffect, StateField } from '@codemirror/state';

import type { CommentDisplayMode } from '@/shared/types/settings';

import type { FailureKind } from './commentTypes';

export type { CommentDisplayMode };

export interface CommentTranslationEntry {
  /** 组在文档中的起始偏移。 */
  from: number;
  /** 组在文档中的结束偏移。 */
  to: number;
  /** 译文（多行以 `\n` 连接）。 */
  text: string;
  /** 失败原因（有值表示未翻成，呈现层画 reason chip）。 */
  reason?: string;
  failureKind?: FailureKind;
  /** 所属组标识（`CommentGroup.startLine`，1-based）—— 单组重试与 pending 替换的定位依据。 */
  groupKey?: number;
  /** 正在翻译中的占位条目（`text` 为空；组 settled / 运行结束时清除）。 */
  pending?: boolean;
}

export interface CommentTranslationPayload {
  mode: CommentDisplayMode;
  entries: readonly CommentTranslationEntry[];
}

const EMPTY: CommentTranslationPayload = { mode: 'off', entries: [] };

/** 推送译文的唯一写入口（整体替换语义）。 */
export const setCommentTranslations = StateEffect.define<CommentTranslationPayload>();

export const commentTranslationField = StateField.define<CommentTranslationPayload>({
  create: () => EMPTY,
  update(value, tr) {
    let next = value;

    if (tr.docChanged && next.entries.length > 0) {
      const mapped: CommentTranslationEntry[] = [];
      for (const entry of next.entries) {
        const from = tr.changes.mapPos(entry.from, 1);
        const to = tr.changes.mapPos(entry.to, -1);
        if (from < to) mapped.push({ ...entry, from, to });
      }
      next = { ...next, entries: mapped };
    }

    for (const effect of tr.effects) {
      if (effect.is(setCommentTranslations)) next = effect.value;
    }

    return next;
  },
});
