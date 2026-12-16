import React from 'react';

import { TrashIcon } from '@/shared/components/icons';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import { useDebugStore } from '../store/debugStore';

interface DebugConsoleClearButtonProps {
  projectId: ProjectId | null;
  selectedSessionId: string | null;
}

/** 标题栏里的 Console 清理按钮（图标按钮，不单独占一行）。 */
function DebugConsoleClearButton({ projectId, selectedSessionId }: DebugConsoleClearButtonProps) {
  const clearConsole = useDebugStore((s) => s.clearConsole);
  return (
    <button
      type="button"
      aria-label="Clear debug console"
      title="Clear debug console"
      onClick={() => {
        if (projectId) clearConsole(projectId, selectedSessionId);
      }}
      className="ml-0.5 inline-flex items-center justify-center h-6 w-6 rounded text-text-muted hover:text-accent-red hover:bg-bg-hover cursor-pointer transition-colors shrink-0"
    >
      <TrashIcon size={12} />
    </button>
  );
}

export default React.memo(DebugConsoleClearButton);
