import React, { useEffect, useState } from 'react';

import { Loader2 } from '@/shared/components/icons';

interface DebugLaunchProgressProps {
  /** 当前阶段文案（如 `Building test binary…` / `Starting debug session…`）。 */
  label: string;
  /** 阶段开始时间（epoch ms）；缺省时用组件挂载时间兜底（launching 阶段无时间戳）。 */
  startedAt?: number;
}

/**
 * 无头构建 / 会话启动期的不确定进度条。
 *
 * cargo / go test -c 没有统一的百分比进度协议，因此只展示「正在做什么 + 已用时长」；
 * `aria-live` 让读屏与视觉用户拿到同一状态。
 */
function DebugLaunchProgress({ label, startedAt }: DebugLaunchProgressProps) {
  const [mountedAt] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  const start = startedAt ?? mountedAt;

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const elapsedSeconds = Math.max(0, Math.floor((now - start) / 1000));

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="debug-launch-progress"
      className="shrink-0 border-b border-border bg-bg-secondary/70 px-3 py-1.5"
    >
      <div className="flex items-center gap-2 text-[calc(var(--font-size)-1px)] text-text-secondary">
        <Loader2 size={12} className="animate-spin text-accent-blue shrink-0" aria-hidden="true" />
        <span className="truncate">{label}</span>
        <span className="ml-auto tabular-nums text-text-muted shrink-0">{elapsedSeconds}s</span>
      </div>
      <div className="mt-1 h-0.5 w-full overflow-hidden rounded-full bg-bg-tertiary">
        <div className="debug-build-indeterminate h-full w-1/3 rounded-full bg-accent-blue" />
      </div>
    </div>
  );
}

export default React.memo(DebugLaunchProgress);
