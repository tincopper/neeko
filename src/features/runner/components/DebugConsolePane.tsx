import React, { useEffect, useMemo, useRef } from 'react';

import { createConsoleLinkSession } from '@/features/quick-open';
import ConsoleLinkText from '@/shared/components/ConsoleLinkText';
import { useAppContext } from '@/shared/contexts/AppContext';
import { resolveTerminalType } from '@/shared/utils/terminal';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import type { ConsoleLine } from '../types';

interface DebugConsolePaneProps {
  /**
   * 当前可见的行（父级已按项目 + 选中 session 组装好）。
   *
   * 必须由父级传入而不是本组件直读 store：否则「有没有行」的判定与渲染会各写一套
   * 归属比较，出现「判定说有行、渲染却没行」。
   */
  lines: readonly ConsoleLine[];
  /** 链接解析所属项目；null = 未选定项目，不解析链接。 */
  projectId: ProjectId | null;
  /** 项目主仓根（workspace 根缺失时的回落基准）。 */
  projectPath: string;
}

/** Debug console — same bg / fg / size / typeface as Task Console (xterm). */
function DebugConsolePane({ lines, projectId, projectPath }: DebugConsolePaneProps) {
  const { config } = useAppContext();
  const linkSession = useMemo(
    () => (projectId ? createConsoleLinkSession({ projectId, projectPath }) : null),
    [projectId, projectPath],
  );

  const consoleEndRef = useRef<HTMLDivElement>(null);

  /** Same typeface + size as Task Console / xterm (shared factory, see resolveTerminalType). */
  const terminalType = useMemo(
    () =>
      resolveTerminalType({
        terminalFontSize: config.terminalFontSize,
        monoFontFamily: config.monoFontFamily,
        fontFamily: config.fontFamily,
      }),
    [config.terminalFontSize, config.monoFontFamily, config.fontFamily],
  );

  // Pane mounts only when the console tab is active — scroll on mount + new lines.
  useEffect(() => {
    consoleEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [lines]);

  return (
    <div
      className="flex-1 flex flex-col min-h-0 min-w-0"
      style={{ backgroundColor: 'var(--terminal-bg, var(--bg-secondary))' }}
    >
      <div
        className="flex-1 overflow-y-auto px-3 py-1.5 space-y-0.5"
        style={{
          fontSize: `${terminalType.fontSize}px`,
          fontFamily: terminalType.fontFamily,
          color: 'var(--terminal-fg, var(--text-secondary))',
          lineHeight: 1.35,
        }}
      >
        {lines.length === 0 ? (
          <div
            className="h-full flex items-center justify-center px-3 text-center leading-relaxed"
            style={{
              fontSize: `${terminalType.fontSize}px`,
              fontFamily: terminalType.fontFamily,
              color: 'var(--terminal-fg-dim, var(--text-muted))',
            }}
          >
            Debug output and build messages appear here.
          </div>
        ) : (
          lines.map((line) => (
            <div
              key={line.id}
              className="whitespace-pre-wrap"
              style={{
                fontSize: `${terminalType.fontSize}px`,
                fontFamily: terminalType.fontFamily,
                color:
                  line.kind === 'in'
                    ? 'var(--accent-blue)'
                    : line.kind === 'err'
                      ? 'var(--accent-red)'
                      : line.kind === 'sys'
                        ? 'var(--terminal-fg-dim, var(--text-muted))'
                        : 'var(--terminal-fg, var(--text-secondary))',
              }}
            >
              {line.kind === 'in' ? (
                <>
                  › <ConsoleLinkText text={line.text} session={linkSession} />
                </>
              ) : (
                <ConsoleLinkText text={line.text} session={linkSession} />
              )}
            </div>
          ))
        )}
        <div ref={consoleEndRef} />
      </div>
    </div>
  );
}

export default React.memo(DebugConsolePane);
