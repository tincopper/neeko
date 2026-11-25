import React from 'react';

import { cn } from '@/lib/utils';
import { Bug } from '@/shared/components/icons';
import { fullSessionLabel, shortSessionLabel } from '@/shared/utils/sessionLabel';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/ui/Select';

import type { DapSessionInfo, JavaBackendLabel } from '../types';

interface DebugSessionBadgeProps {
  /** 当前项目的调试会话，包含 live 与终态记录。 */
  sessions: readonly DapSessionInfo[];
  /** 当前项目选中的 session ID；无选择时为 null。 */
  selectedSessionId: string | null;
  /** Java 后端标注只对应当前选中 session。 */
  javaBackendLabel: JavaBackendLabel | null;
  onSelectSession: (sessionId: string) => void;
  /** 「重试 JDTLS」：由父层清除项目降级记忆。 */
  onRetryJdtls: () => void;
}

const STATUS_DOT: Record<string, string> = {
  starting: 'bg-accent-blue animate-pulse',
  running: 'bg-accent-green animate-pulse',
  stopped: 'bg-accent-yellow',
  terminated: 'bg-text-muted',
  ended: 'bg-text-muted',
};

function statusLabel(status: string): string {
  switch (status) {
    case 'starting':
      return 'Starting';
    case 'running':
      return 'Running';
    case 'stopped':
      return 'Stopped';
    case 'terminated':
    case 'ended':
      return 'Ended';
    default:
      return status;
  }
}

/** Debug 品牌、当前 session selector 与其 Java backend 标注。 */
function DebugSessionBadge({
  sessions,
  selectedSessionId,
  javaBackendLabel,
  onSelectSession,
  onRetryJdtls,
}: DebugSessionBadgeProps) {
  const selected = sessions.find((session) => session.sessionId === selectedSessionId) ?? null;
  const canRetry = javaBackendLabel === 'host (fallback)';

  return (
    <div className="inline-flex items-center gap-1.5 px-2.5 min-w-0 max-w-[min(40vw,320px)]">
      <Bug size={13} className="text-text-secondary shrink-0" />
      <span className="text-[var(--font-size)] font-medium text-text-primary shrink-0">Debug</span>
      {sessions.length > 0 ? (
        <Select
          value={selected?.sessionId ?? ''}
          onValueChange={onSelectSession}
          disabled={sessions.length < 2}
        >
          <SelectTrigger
            aria-label="Debug session"
            className={cn(
              // 宽度由内容决定但**有上限**：全称会撑开标题栏、把右侧按钮挤走。
              'h-6 min-w-0 max-w-[min(28vw,240px)] gap-1 border-0 bg-transparent px-1.5 py-0',
              'text-[calc(var(--font-size)-1px)] hover:bg-bg-hover focus:border-transparent',
              sessions.length < 2 && 'cursor-default opacity-100',
            )}
            title={
              selected
                ? `${statusLabel(selected.status)} · ${selected.configName}`
                : 'No session selected'
            }
          >
            <span
              aria-hidden="true"
              className={cn(
                'w-1.5 h-1.5 rounded-full shrink-0',
                STATUS_DOT[selected?.status ?? ''] ?? 'bg-text-muted',
              )}
            />
            <SelectValue>
              {/* 徽标只放短名（类/方法或方法名），全称在 title 与下拉里。 */}
              <span className="truncate">
                {selected ? shortSessionLabel(selected.configName) : 'No session'}
              </span>
            </SelectValue>
          </SelectTrigger>
          <SelectContent position="popper" className="min-w-[240px] max-w-[min(90vw,720px)]">
            {sessions.map((session) => (
              <SelectItem
                key={session.sessionId}
                value={session.sessionId}
                aria-label={`${session.configName} · ${statusLabel(session.status)}`}
                className="flex items-center gap-2 px-2 py-1.5"
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    'inline-block w-1.5 h-1.5 rounded-full shrink-0',
                    STATUS_DOT[session.status] ?? 'bg-text-muted',
                  )}
                />
                {/* 下拉项显示完整会话名（含包/类/模块前缀），不截断：
                    同名函数只能靠前缀区分，截断会让两个选项看起来一模一样。 */}
                <span className="whitespace-nowrap">{fullSessionLabel(session.configName)}</span>
                <span className="ml-auto pl-2 shrink-0 text-[10px] text-text-muted">
                  {statusLabel(session.status)}
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : (
        <span className="text-[calc(var(--font-size)-1px)] text-text-muted">No session</span>
      )}
      {javaBackendLabel ? (
        <button
          type="button"
          disabled={!canRetry}
          onClick={onRetryJdtls}
          title={
            canRetry
              ? 'Click to re-enable the JDTLS backend for this project, then Debug again'
              : `Java backend: ${javaBackendLabel}`
          }
          className={cn(
            'shrink-0 rounded-sm px-1 text-[calc(var(--font-size)-2px)]',
            javaBackendLabel === 'jdtls'
              ? 'text-text-muted bg-bg-tertiary/40'
              : 'text-status-warning bg-status-warning/10',
            canRetry && 'cursor-pointer hover:underline',
          )}
        >
          {javaBackendLabel}
        </button>
      ) : null}
    </div>
  );
}

export default React.memo(DebugSessionBadge);
