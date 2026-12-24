/**
 * 注释翻译失败详情对话框（R3.3）。
 *
 * 展示运行上下文与逐条失败诊断（原文、类型、原因、原始响应摘要、尝试次数、错误栈），
 * 支持复制全部/单条诊断并反馈成功/失败；复制统一走 useCopyToClipboard。
 *
 * 数据来源只有一个：`report`。不再单独接收 `failures` —— 那与 `report.failures`
 * 是同一份事实的第二份副本。
 */
import { memo, useCallback, useState } from 'react';

import { cn } from '@/lib/utils';
import { useCopyToClipboard } from '@/shared/hooks/useCopyToClipboard';
import { Button } from '@/ui/Button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/ui/Dialog';

import type { CommentFailureDetail, FailureKind } from '../comment/failureDetails';
import {
  formatDiagnosticReport,
  type CommentTranslationDiagnosticReport,
} from '../hooks/commentTranslationDiagnostics';

export interface CommentTranslationFailureDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  report: CommentTranslationDiagnosticReport | null;
}

/** 失败类型的文案与徽标配色：新增类型只改这两张表，UI 分支不动。 */
const FAILURE_KIND_LABEL: Record<FailureKind, string> = {
  validation: '校验失败',
  transport: '传输失败',
};

const FAILURE_KIND_BADGE_CLASS: Record<FailureKind, string> = {
  validation: 'text-accent-yellow',
  transport: 'text-accent-red',
};

const BADGE_CLASS = 'rounded bg-bg-selected px-1.5 py-0.5 text-meta';

function DetailBlock({ label, text }: { label: string; text: string }) {
  return (
    <div className="mt-2">
      <div className="text-meta text-text-muted">{label}</div>
      <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-all rounded bg-bg-secondary p-2 font-mono text-meta text-text-primary">
        {text}
      </pre>
    </div>
  );
}

interface FailureDetailCardProps {
  failure: CommentFailureDetail;
  index: number;
  onCopy: (index: number) => void;
}

const FailureDetailCard = memo(function FailureDetailCard({
  failure,
  index,
  onCopy,
}: FailureDetailCardProps) {
  return (
    <section className="rounded-md border border-border bg-bg-tertiary p-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="font-mono text-text-primary">
            L{failure.fromLine}-{failure.toLine}
          </span>
          <span className={cn(BADGE_CLASS, FAILURE_KIND_BADGE_CLASS[failure.kind])}>
            {FAILURE_KIND_LABEL[failure.kind]}
          </span>
          <span className="text-meta text-text-muted">尝试 {failure.attempts} 次</span>
        </div>
        <Button
          variant="ghost"
          size="xs"
          aria-label={`复制第 ${index + 1} 条诊断`}
          onClick={() => onCopy(index)}
        >
          复制此条
        </Button>
      </div>

      <div className="mt-2 text-sm text-text-secondary">原因：{failure.reason}</div>
      <DetailBlock label="原文" text={failure.source} />
      {failure.rawResponse !== undefined && (
        <DetailBlock label="原始响应" text={failure.rawResponse} />
      )}
      {failure.errorStack !== undefined && (
        <DetailBlock label="错误堆栈" text={failure.errorStack} />
      )}
    </section>
  );
});

const CommentTranslationFailureDialog = ({
  open,
  onOpenChange,
  report,
}: CommentTranslationFailureDialogProps) => {
  const [copyOk, setCopyOk] = useState<boolean | null>(null);
  const copy = useCopyToClipboard();
  const failures = report?.failures ?? [];

  const handleOpenChange = useCallback(
    (next: boolean) => {
      if (!next) setCopyOk(null);
      onOpenChange(next);
    },
    [onOpenChange],
  );

  const copyReport = useCallback(
    async (target: CommentTranslationDiagnosticReport, label: string) => {
      setCopyOk(await copy(formatDiagnosticReport(target), label));
    },
    [copy],
  );

  const handleCopyAll = useCallback(() => {
    if (!report) return;
    void copyReport(report, 'diagnostics');
  }, [copyReport, report]);

  const handleCopyOne = useCallback(
    (index: number) => {
      const failure = report?.failures[index];
      if (!report || !failure) return;
      void copyReport({ ...report, failures: [failure] }, 'diagnostic');
    },
    [copyReport, report],
  );

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-[640px]">
        <DialogHeader>
          <DialogTitle>注释翻译失败详情</DialogTitle>
          <DialogDescription>
            {report ? `共 ${failures.length} 组失败 · ${report.timestamp}` : '暂无诊断报告'}
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[60vh] overflow-auto pr-1">
          {report ? (
            <dl className="mb-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
              <dt className="text-text-muted">文件</dt>
              <dd className="font-mono break-all text-text-primary">{report.filePath}</dd>
              <dt className="text-text-muted">目标语言</dt>
              <dd className="text-text-primary">{report.targetLanguage}</dd>
              <dt className="text-text-muted">Agent</dt>
              <dd className="font-mono text-text-primary">{report.agentId}</dd>
              <dt className="text-text-muted">模型</dt>
              <dd className="font-mono text-text-primary">{report.modelId ?? '未指定'}</dd>
              <dt className="text-text-muted">Profile</dt>
              <dd className="font-mono text-text-primary">{report.profile}</dd>
              <dt className="text-text-muted">时间</dt>
              <dd className="font-mono text-text-primary">{report.timestamp}</dd>
            </dl>
          ) : (
            <p className="mb-3 text-sm text-text-muted">没有可展示的诊断报告。</p>
          )}

          {failures.length === 0 ? (
            <p className="text-sm text-text-muted">没有失败记录。</p>
          ) : (
            <div className="flex flex-col gap-2">
              {failures.map((failure, index) => (
                <FailureDetailCard
                  key={`${failure.address}-${failure.groupKey}-${index}`}
                  failure={failure}
                  index={index}
                  onCopy={handleCopyOne}
                />
              ))}
            </div>
          )}
        </div>

        <DialogFooter className="items-center">
          {copyOk !== null && (
            <span
              role="status"
              className={copyOk ? 'text-meta text-accent-green' : 'text-meta text-accent-red'}
            >
              {copyOk ? '已复制' : '复制失败'}
            </span>
          )}
          <Button variant="secondary" size="sm" onClick={() => handleOpenChange(false)}>
            关闭
          </Button>
          <Button variant="primary" size="sm" disabled={!report} onClick={handleCopyAll}>
            复制全部诊断
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default memo(CommentTranslationFailureDialog);
