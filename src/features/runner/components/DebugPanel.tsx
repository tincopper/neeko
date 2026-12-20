import React, { useCallback, useEffect, useMemo } from 'react';

import { cn } from '@/lib/utils';
import { X } from '@/shared/components/icons';
import { useRunPreflight } from '@/shared/contexts';
import { useDragResize } from '@/shared/hooks/useDragResize';
import { useProjectStore } from '@/shared/store/projectStore';
import { activeWorkspaceSession } from '@/shared/store/workspaceStore';
import { Island } from '@/ui/Island';

import { useDebugPanelProgress } from '../hooks/useDebugPanelProgress';
import { useDebugPanelShortcuts } from '../hooks/useDebugPanelShortcuts';
import { useSelectedDebugSession } from '../hooks/useSelectedDebugSession';
import { useDebugStore } from '../store/debugStore';
import type { DebugPanelTab } from '../types';

import DebugBreakpointsPane from './DebugBreakpointsPane';
import DebugConsoleClearButton from './DebugConsoleClearButton';
import DebugConsolePane from './DebugConsolePane';
import DebugFramesColumn from './DebugFramesColumn';
import DebugLaunchProgress from './DebugLaunchProgress';
import DebugSessionBadge from './DebugSessionBadge';
import DebugToolbar, { type DebugToolbarAction } from './DebugToolbar';
import DebugVariablesPane from './DebugVariablesPane';
import { EmptyHint } from './PanePrimitives';

const EMPTY_DIAGNOSTICS: readonly never[] = Object.freeze([]);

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
  const {
    projectId,
    sessions: sessionRecords,
    selectedSessionId,
    record,
  } = useSelectedDebugSession();
  const sessions = useMemo(() => sessionRecords.map((item) => item.info), [sessionRecords]);
  const session = record?.info ?? null;
  const activeProjectId = projectId;
  const activeProjectPath = useProjectStore((s) => s.activeProject?.path ?? '');
  const projectPath = record?.info.projectPath ?? activeProjectPath;
  const selectSession = useDebugStore((s) => s.selectSession);
  const deleteSession = useDebugStore((s) => s.deleteSession);

  const panelTab = useDebugStore((s) => s.panelTab);
  const closePanel = useDebugStore((s) => s.closePanel);
  const setPanelTab = useDebugStore((s) => s.setPanelTab);
  const control = useDebugStore((s) => s.control);
  const stop = useDebugStore((s) => s.stop);
  const rerun = useDebugStore((s) => s.rerun);
  const saveDirtyFiles = useRunPreflight();
  const lastLaunch = record?.lastLaunch ?? null;
  const { isLaunching, progress } = useDebugPanelProgress(projectId);
  const hydrateAttempts = useDebugStore((s) => s.hydrateAttempts);
  const setBreakpointsMuted = useDebugStore((s) => s.setBreakpointsMuted);

  const listAllBreakpoints = useDebugStore((s) => s.listAllBreakpoints);
  const projectDiagnostics = useDebugStore((s) =>
    projectId ? (s.projectDiagnostics[projectId] ?? EMPTY_DIAGNOSTICS) : EMPTY_DIAGNOSTICS,
  );
  const projectConsoleLines = useMemo(
    () => [...projectDiagnostics, ...(record?.consoleLines ?? [])],
    [projectDiagnostics, record],
  );
  const projectError = useDebugStore((s) =>
    projectId ? (s.projectErrors[projectId] ?? null) : null,
  );
  /**
   * 错误横幅的**结构化来源**：项目级启动错误（`projectErrors`）优先，其次 session 自身错误。
   *
   * 此前从 `projectDiagnostics` 里反推「最后一条 err 就是横幅」—— 那是拿日志当状态：
   * 诊断有 200 行上限，被截断后横幅会显示一条无关的旧错误；且「哪些 err 属于横幅」
   * 与「哪些属于日志」本就没有判据。
   */
  const visibleError = projectError ?? record?.error ?? null;
  const breakpointsMap = useDebugStore((s) => (projectId ? s.breakpoints[projectId] : undefined));
  const bpCount = useMemo(
    () => (projectId ? listAllBreakpoints(projectId).length : 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [projectId, breakpointsMap, listAllBreakpoints],
  );
  const muted = useDebugStore((s) => (projectId ? !!s.breakpointsMuted[projectId] : false));

  useEffect(() => {
    if (projectId) void hydrateAttempts(projectId);
  }, [hydrateAttempts, projectId]);
  /** Rerun 门控：intent 附属于选中 session，且该项目没有另一条启动链。 */
  const canRerun = !!session && !!lastLaunch && !isLaunching;
  const rerunLabel = lastLaunch?.label;

  // 面板高度 / 侧栏宽度：同一套拖拽 + 持久化（实现见 shared/hooks/useDragResize）。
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

  const handleToolbar = useCallback(
    (action: DebugToolbarAction) => {
      const targetSessionId = selectedSessionId;
      if (action === 'stop') {
        if (targetSessionId) void stop(targetSessionId);
        return;
      }
      if (action === 'rerun') {
        if (projectId && targetSessionId) {
          const workspace = activeWorkspaceSession(projectId);
          void saveDirtyFiles(workspace).then((saved) => {
            if (!saved || activeWorkspaceSession(projectId).key !== workspace.key) return;
            void rerun(projectId, targetSessionId);
          });
        }
        return;
      }
      if (targetSessionId) void control(action, targetSessionId);
    },
    [control, stop, rerun, projectId, saveDirtyFiles, selectedSessionId],
  );

  // 面板级快捷键：可用性判定与工具栏按钮的 `disabled` 同源（见 `canRunDebugAction`）。
  const availability = useMemo(
    () => ({ live, isStopped, isRunning, canRerun }),
    [live, isStopped, isRunning, canRerun],
  );
  // 挂载即可见（PanelHost 只在槽位占用 debug 时渲染本组件），快捷键门控只取决于会话。
  const { shortcutHints } = useDebugPanelShortcuts({
    enabled: !!session,
    availability,
    onAction: handleToolbar,
  });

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
            sessions={sessions}
            selectedSessionId={selectedSessionId}
            onSelectSession={selectSession}
            onDeleteSession={deleteSession}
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
              shortcutHints={shortcutHints}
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

          {panelTab === 'console' && projectConsoleLines.length > 0 ? (
            <DebugConsoleClearButton projectId={projectId} selectedSessionId={selectedSessionId} />
          ) : null}

          <button
            type="button"
            className="ml-0.5 mr-1 inline-flex items-center justify-center h-6 w-6 rounded text-text-muted hover:text-text-primary hover:bg-bg-hover cursor-pointer transition-colors shrink-0"
            title="Hide panel"
            onClick={() => {
              if (activeProjectId) closePanel(activeProjectId);
            }}
          >
            <X size={13} />
          </button>
        </div>

        {visibleError ? (
          <div className="shrink-0 px-3 py-1 text-[calc(var(--font-size)-1px)] text-accent-red bg-accent-red/8 border-b border-border truncate">
            {visibleError}
          </div>
        ) : null}

        {progress ? (
          <DebugLaunchProgress label={progress.label} startedAt={progress.startedAt} />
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
            <DebugConsolePane
              lines={projectConsoleLines}
              projectId={projectId}
              projectPath={projectPath}
            />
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
