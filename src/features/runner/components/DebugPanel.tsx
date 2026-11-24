import React, { useCallback, useMemo } from 'react';

import { cn } from '@/lib/utils';
import { X } from '@/shared/components/icons';
import { useRunPreflight } from '@/shared/contexts';
import { useProjectStore } from '@/shared/store/projectStore';
import { activeWorkspaceSession } from '@/shared/store/workspaceStore';
import { Island } from '@/ui/Island';

import { useDragResize } from '../hooks/useDragResize';
import { useVisibleDebugSession } from '../hooks/useVisibleDebugSession';
import { consoleLinesFor } from '../sessionVisibility';
import { statusMeta } from '../statusMeta';
import { useDebugStore } from '../store/debugStore';
import { useJavaDebugStore } from '../store/javaDebugStore';
import type { DebugPanelTab } from '../types';

import DebugBreakpointsPane from './DebugBreakpointsPane';
import DebugConsolePane from './DebugConsolePane';
import DebugFramesColumn from './DebugFramesColumn';
import DebugSessionBadge from './DebugSessionBadge';
import DebugToolbar, { type DebugToolbarAction } from './DebugToolbar';
import DebugVariablesPane from './DebugVariablesPane';
import { EmptyHint } from './PanePrimitives';

const VIEW_TABS: { id: DebugPanelTab; label: string }[] = [
  { id: 'session', label: 'Frames & Variables' },
  { id: 'console', label: 'Console' },
  { id: 'breakpoints', label: 'Breakpoints' },
];

/**
 * Bottom debug panel shell — theme tokens, resizable height + frames column,
 * header with tabs. Pane bodies live in sibling `Debug*Pane/Column` files.
 * Layout/chrome aligned with RightPanel + GitCommitPanel.
 */
function DebugPanel() {
  const session = useVisibleDebugSession();
  const activeProjectId = useProjectStore((s) => s.activeProject?.id ?? null);
  const panelOpen = useDebugStore((s) => s.panelOpen);

  /** 「重试 JDTLS」：清除本会话的降级记忆并提示再点 Debug（不自动重启会话）。 */
  const handleRetryJdtls = useCallback(() => {
    if (!activeProjectId) return;
    useJavaDebugStore.getState().clearHostFallback(activeProjectId);
    useJavaDebugStore.getState().setBackendLabel(null);
    useDebugStore
      .getState()
      .pushConsole('sys', 'JDTLS backend re-enabled for this project — click Debug to retry.');
  }, [activeProjectId]);
  const panelTab = useDebugStore((s) => s.panelTab);
  const setPanelOpen = useDebugStore((s) => s.setPanelOpen);
  const setPanelTab = useDebugStore((s) => s.setPanelTab);
  const control = useDebugStore((s) => s.control);
  const stop = useDebugStore((s) => s.stop);
  const rerun = useDebugStore((s) => s.rerun);
  const saveDirtyFiles = useRunPreflight();
  const lastLaunch = useDebugStore((s) => s.lastLaunch);
  const isLaunching = useDebugStore((s) => s.isLaunching);
  const setBreakpointsMuted = useDebugStore((s) => s.setBreakpointsMuted);

  const listAllBreakpoints = useDebugStore((s) => s.listAllBreakpoints);
  const error = useDebugStore((s) => s.error);
  const errorProjectId = useDebugStore((s) => s.errorProjectId);
  const consoleLines = useDebugStore((s) => s.consoleLines);
  /** Console 的可见性 = 行属于当前项目（唯一判定 `consoleLinesFor`，与会话无关）。 */
  const projectConsoleLines = useMemo(
    () => consoleLinesFor(consoleLines, activeProjectId),
    [consoleLines, activeProjectId],
  );
  const rawJavaBackendLabel = useJavaDebugStore((s) => s.backendLabel);
  /** error 按所属项目屏蔽（#14）：errorProjectId 由所有 error 写入点携带。 */
  const visibleError = errorProjectId !== null && errorProjectId === activeProjectId ? error : null;
  const javaBackendLabel = session ? rawJavaBackendLabel : null;
  const activeProject = useProjectStore((s) => s.activeProject);
  const projectId = activeProject?.id ?? null;
  const breakpointsMap = useDebugStore((s) => (projectId ? s.breakpoints[projectId] : undefined));
  const bpCount = useMemo(
    () => (projectId ? listAllBreakpoints(projectId).length : 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [projectId, breakpointsMap, listAllBreakpoints],
  );
  const muted = useDebugStore((s) => (projectId ? !!s.breakpointsMuted[projectId] : false));
  /** Rerun 门控（对齐 #14/I7）：intent 属当前项目 + 无在途启动链。 */
  const canRerun = !!lastLaunch && lastLaunch.projectId === projectId && !isLaunching;
  const rerunLabel = lastLaunch?.projectId === projectId ? lastLaunch.label : undefined;

  // 面板高度 / 侧栏宽度：同一套拖拽 + 持久化（实现见 hooks/useDragResize）。
  const { size: panelHeight, startResize: startPanelResize } = useDragResize({
    storageKey: 'neeko.debug.panelHeight',
    defaultSize: 260,
    min: 140,
    max: () => Math.floor(window.innerHeight * 0.7),
    axis: 'vertical',
    cursor: 'row-resize',
  });
  const { size: framesWidth, startResize: startFramesResize } = useDragResize({
    storageKey: 'neeko.debug.framesWidth',
    defaultSize: 280,
    min: 160,
    max: 560,
    axis: 'horizontal',
    cursor: 'col-resize',
  });

  const live = !!session && session.status !== 'terminated' && session.status !== 'ended';
  const isStopped = live && session?.status === 'stopped';
  const isRunning = live && !isStopped;
  const meta = statusMeta(session?.status, !!visibleError);

  const handleToolbar = useCallback(
    (action: DebugToolbarAction) => {
      if (action === 'stop') {
        void stop();
        return;
      }
      if (action === 'rerun') {
        if (projectId) {
          const workspace = activeWorkspaceSession(projectId);
          void saveDirtyFiles(workspace).then((saved) => {
            if (!saved || activeWorkspaceSession(projectId).key !== workspace.key) return;
            void rerun(projectId);
          });
        }
        return;
      }
      void control(action);
    },
    [control, stop, rerun, projectId, saveDirtyFiles],
  );

  if (!panelOpen) return null;

  // Island shell (ui/Island): surface + gutters shared with DockZone / center editor.
  return (
    <div className="shrink-0 mx-11 px-px pb-0.5">
      <Island className="relative" style={{ height: panelHeight }}>
        {/* Top edge resize handle — full-width strip like SplitLayout */}
        {/* eslint-disable jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/no-noninteractive-tabindex */}
        <div
          role="separator"
          tabIndex={0}
          className="absolute top-0 left-0 right-0 h-3 z-20 cursor-row-resize group"
          onMouseDown={startPanelResize}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
            }
          }}
          title="Drag to resize debug panel"
          aria-orientation="horizontal"
          aria-label="Resize debug panel"
        >
          <div className="absolute left-0 right-0 top-0 h-1 bg-transparent group-hover:bg-accent-blue/50 group-active:bg-accent-blue/60 transition-colors rounded-t-lg" />
          <div className="absolute left-1/2 top-1 -translate-x-1/2 w-8 h-[3px] rounded-full bg-border/80 group-hover:bg-accent-blue/70 group-active:bg-accent-blue transition-colors" />
        </div>
        {/* eslint-enable jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/no-noninteractive-tabindex */}

        {/* Header — island tab bar density */}
        <div className="flex items-center border-b border-border shrink-0 bg-bg-secondary h-8 rounded-t-lg">
          <DebugSessionBadge
            statusLabel={meta.label}
            statusDot={meta.dot}
            configName={session?.configName ?? null}
            javaBackendLabel={javaBackendLabel}
            onRetryJdtls={handleRetryJdtls}
          />

          <div className="w-px h-3.5 bg-border shrink-0" />

          <div className="px-1 shrink-0">
            <DebugToolbar
              size="sm"
              variant="flat"
              isStopped={isStopped}
              isRunning={isRunning}
              showStop
              onAction={handleToolbar}
              canRerun={canRerun}
              rerunLabel={rerunLabel}
              muted={muted}
              total={bpCount}
              onToggleMute={() => {
                if (projectId) void setBreakpointsMuted(projectId, !muted);
              }}
            />
          </div>
          <div className="flex-1 min-w-0" />

          {/* Tabs — underline active style (RightPanel) */}
          <div className="inline-flex items-stretch h-full shrink-0">
            {VIEW_TABS.map((t) => {
              const active = panelTab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setPanelTab(t.id)}
                  className={cn(
                    'px-3 text-xs transition-colors duration-100 cursor-pointer border-b-2 h-full',
                    active
                      ? 'border-accent-blue text-text-primary'
                      : 'border-transparent text-text-secondary hover:text-text-primary',
                  )}
                >
                  {t.label}
                  {t.id === 'breakpoints' && bpCount > 0 ? (
                    <span className="ml-1 text-accent-red tabular-nums">{bpCount}</span>
                  ) : null}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            className="ml-0.5 mr-1 inline-flex items-center justify-center h-6 w-6 rounded text-text-muted hover:text-text-primary hover:bg-bg-hover cursor-pointer transition-colors shrink-0"
            title="Hide panel"
            onClick={() => setPanelOpen(false)}
          >
            <X size={13} />
          </button>
        </div>

        {visibleError ? (
          <div className="shrink-0 px-3 py-1 text-[calc(var(--font-size)-1px)] text-accent-red bg-accent-red/8 border-b border-border truncate">
            {visibleError}
          </div>
        ) : null}

        {/* Body —— session 页签以「当前项目可见会话」为门控；console 页签以「当前项目有行」
            为门控（会话建立前的失败也要能显示证据）。会话隔离仍由 `isSessionVisibleFor` 承担，
            console 隔离由行归属承担 —— 换项目不清空行，切回原项目历史仍在。 */}
        {panelTab === 'session' &&
          (session ? (
            <div className="flex-1 flex min-h-0">
              <DebugFramesColumn width={framesWidth} onResizeStart={startFramesResize} />
              <DebugVariablesPane />
            </div>
          ) : (
            <div className="flex-1 flex items-center justify-center">
              <EmptyHint>Start debugging to inspect frames &amp; variables</EmptyHint>
            </div>
          ))}

        {panelTab === 'console' &&
          (projectConsoleLines.length > 0 ? (
            <DebugConsolePane lines={projectConsoleLines} />
          ) : (
            <div className="flex-1 flex items-center justify-center">
              <EmptyHint>No debug output yet for this project</EmptyHint>
            </div>
          ))}

        {panelTab === 'breakpoints' && <DebugBreakpointsPane />}
      </Island>
    </div>
  );
}

export default React.memo(DebugPanel);
