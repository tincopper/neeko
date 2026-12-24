/**
 * 注释翻译的**失败详情入口**：空闲且有失败时才出现的告警图标 + 失败详情对话框。
 *
 * 与主翻译按钮分开：主按钮只负责「翻译 / 停止」，失败诊断是它之后的独立动作；
 * 对话框的打开状态也归这里 —— 主按钮不必知道对话框的存在。
 */
import React, { useState } from 'react';

import { TriangleAlert } from '@/shared/components/icons';

import type { CommentTranslationDiagnosticReport } from '../hooks/commentTranslationDiagnostics';

import CommentTranslationFailureDialog from './CommentTranslationFailureDialog';
import { COMMENT_TRANSLATION_ICON_BTN } from './commentTranslationIconButton';

export interface CommentTranslationFailureEntryProps {
  /** 上一轮失败的注释组数（entry 带 reason 的条数）。 */
  failed: number;
  /** 最近一次非缓存运行的诊断报告。 */
  report: CommentTranslationDiagnosticReport | null;
  /** 运行中隐藏入口：失败计数属于上一轮，与进行中的进度混排会误导。 */
  running: boolean;
}

const CommentTranslationFailureEntry: React.FC<CommentTranslationFailureEntryProps> = ({
  failed,
  report,
  running,
}) => {
  const [open, setOpen] = useState(false);

  if (failed <= 0 || running) return null;

  return (
    <>
      <button
        type="button"
        className={`${COMMENT_TRANSLATION_ICON_BTN} text-accent-yellow hover:bg-bg-hover`}
        onClick={() => setOpen(true)}
        title={`查看翻译失败详情（${failed} 组失败）`}
        aria-label="查看翻译失败详情"
      >
        <TriangleAlert size={14} />
      </button>
      <CommentTranslationFailureDialog open={open} onOpenChange={setOpen} report={report} />
    </>
  );
};

export default React.memo(CommentTranslationFailureEntry);
