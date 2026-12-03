import React from 'react';

import { IS_MACOS } from '@/shared/utils/platform';

import neekoIcon from '../assets/neeko-icon.png';

import { useFullscreen } from './useFullscreen';
import WindowControls from './WindowControls';

interface TitleBarProps {
  actions?: React.ReactNode;
  /**
   * 应用图标右侧的插槽（应用级入口，如更新提示）。
   *
   * 与图标容器**并列**（不是其子元素）：Tauri 的 `isDragRegion` 从事件目标向上走
   * `composedPath`，可点击元素（button/a…）在无属性时阻断拖拽、`true` 只对直接目标生效 ——
   * 放进图标容器虽仍可点击，但会把可拖拽区域切成碎块，语义上也混了「窗口拖动」与「应用入口」。
   */
  leftActions?: React.ReactNode;
}

function TitleBar({ actions, leftActions }: TitleBarProps) {
  const isFullscreen = useFullscreen();

  return (
    <div
      className={`titlebar flex items-center h-8 shrink-0 select-none ${IS_MACOS && !isFullscreen ? 'pl-[72px]' : ''}`}
      data-tauri-drag-region
    >
      {/* Left: Neeko icon (visual anchor for the drag region) + app-level actions */}
      <div className="flex items-center px-2">
        <div className="relative shrink-0 px-2 py-1 flex items-center gap-1" data-tauri-drag-region>
          <img
            src={neekoIcon}
            className="w-5 h-5 object-contain mx-1"
            alt="Neeko"
            data-tauri-drag-region
          />
        </div>
        {leftActions}
      </div>

      {/* Center spacer (draggable) */}
      <div className="flex-1" data-tauri-drag-region />

      {/* Right: actions + WindowControls */}
      <div className="flex items-center gap-2 shrink-0 px-2">
        {actions}
        {!IS_MACOS && <WindowControls />}
      </div>
    </div>
  );
}

export default React.memo(TitleBar);
