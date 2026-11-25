import React, { useCallback } from 'react';
import { useShallow } from 'zustand/shallow';

import { cn } from '@/lib/utils';
import { useScrollMemory } from '@/shared/hooks/useScrollMemory';
import { useProjectStore } from '@/shared/store/projectStore';
import { buildScrollKey } from '@/shared/utils/scrollMemory';

import { selectedSessionForProject } from '../store/debug/sessionSelectors';
import { useDebugStore } from '../store/debugStore';
import type { StackFrameDto } from '../types';

import { EmptyHint, SectionLabel } from './PanePrimitives';

interface DebugFramesColumnProps {
  width: number;
  onResizeStart: (e: React.MouseEvent) => void;
}

/** Call stack column — subscribes to frames/selection itself. */
function DebugFramesColumn({ width, onResizeStart }: DebugFramesColumnProps) {
  // 滚动记忆：面板关闭重开 / 内部 tab 互切后恢复帧列表位置；按项目隔离。
  const projectId = useProjectStore((s) => s.activeProject?.id ?? null);
  const { record, selectFrame } = useDebugStore(
    useShallow((state) => ({
      record: selectedSessionForProject(state, projectId),
      selectFrame: state.selectFrame,
    })),
  );
  const frames = record?.frames ?? [];
  const selectedFrameId = record?.selectedFrameId ?? null;
  const live = !!record && record.info.status !== 'terminated' && record.info.status !== 'ended';
  const scrollRef = useScrollMemory<HTMLDivElement>(
    buildScrollKey('panel.debug.frames', projectId),
  );

  // 点栈帧只需切帧：源码 tab 的打开（`selectFrame` 内部）与编辑器跟随（从 `location` 派生）
  // 都由此驱动 —— 与自动停点走**同一条路径**，不再依赖「手动点击恰好没有竞态」。
  const handleFrameClick = useCallback(
    async (frame: StackFrameDto) => {
      if (record) await selectFrame(frame.id, record.info.sessionId);
    },
    [record, selectFrame],
  );

  return (
    <div
      className="relative flex flex-col min-h-0 border-r border-border bg-bg-secondary shrink-0"
      style={{ width }}
    >
      <SectionLabel>
        Frames
        {frames.length > 0 ? <span className="ml-auto tabular-nums">{frames.length}</span> : null}
      </SectionLabel>
      <div ref={scrollRef} className="flex-1 overflow-y-auto">
        {frames.length === 0 ? (
          <EmptyHint>{live ? 'No stack frames' : 'Start debugging to inspect frames'}</EmptyHint>
        ) : (
          frames.map((f) => {
            const selected = selectedFrameId === f.id;
            const file = f.sourcePath ? f.sourcePath.split(/[/\\]/).pop() : null;
            return (
              <button
                key={f.id}
                type="button"
                className={cn(
                  'w-full text-left px-2.5 py-1 cursor-pointer transition-colors duration-100',
                  selected
                    ? 'bg-accent-blue/10 text-text-primary'
                    : 'text-text-secondary hover:bg-bg-hover',
                )}
                title={f.sourcePath ?? f.name}
                onClick={() => void handleFrameClick(f)}
              >
                <div className={cn('truncate text-[var(--font-size)]', selected && 'font-medium')}>
                  {f.name}
                </div>
                <div className="truncate text-[10px] text-text-muted mt-0.5">
                  {file ? (
                    <>
                      {file}
                      <span className="text-text-muted">:{f.line}</span>
                    </>
                  ) : (
                    `line ${f.line}`
                  )}
                </div>
              </button>
            );
          })
        )}
      </div>

      {/* Frames width resize handle — RightPanel style */}
      {/* eslint-disable jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/no-noninteractive-tabindex */}
      <div
        role="separator"
        tabIndex={0}
        className="absolute top-0 right-0 bottom-0 w-3 translate-x-1/2 z-10 cursor-col-resize group"
        onMouseDown={onResizeStart}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
          }
        }}
        title="Drag to resize frames"
        aria-orientation="vertical"
        aria-label="Resize frames column"
      >
        <div className="absolute left-1/2 top-0 bottom-0 w-1 -translate-x-1/2 bg-transparent group-hover:bg-accent-blue/50 group-active:bg-accent-blue/60 transition-colors" />
      </div>
      {/* eslint-enable jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/no-noninteractive-tabindex */}
    </div>
  );
}

export default React.memo(DebugFramesColumn);
