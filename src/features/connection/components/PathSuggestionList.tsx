import React from 'react';

import { cn } from '@/lib/utils';

interface PathSuggestionListProps {
  suggestions: string[];
  loading: boolean;
  activeSuggestion: number;
  onSelect: (path: string) => void;
}

/**
 * 远端 / WSL 路径自动补全的下拉列表。
 *
 * SSH 与 WSL 两个对话框此前各有一份**逐字相同**的渲染块（选项行、目录图标、父目录灰字、
 * 高亮态、键盘选择）。差异只有「取哪个列表」与「选中后做什么」，所以做成 props ——
 * 新增第三种远端形态时复用同一实现，而不是复制第三份。
 */
export const PathSuggestionList: React.FC<PathSuggestionListProps> = ({
  suggestions,
  loading,
  activeSuggestion,
  onSelect,
}) => (
  <div className="absolute top-[calc(100%+2px)] left-0 right-0 bg-bg-secondary border border-accent-blue rounded-md shadow-[0_6px_20px_rgba(0,0,0,0.45)] z-[1100] max-h-[220px] overflow-y-auto">
    {loading ? (
      <div className="p-3 text-center text-xs text-text-muted">Loading...</div>
    ) : (
      suggestions.map((s, i) => {
        const parts = s.split('/');
        const name = parts[parts.length - 1] || s;
        const parent = parts.slice(0, -1).join('/') || '/';
        return (
          <div
            key={s}
            role="option"
            tabIndex={0}
            aria-selected={i === activeSuggestion}
            className={cn(
              'flex items-center gap-2 py-[7px] px-3 cursor-pointer border-b border-border-subtle transition-[background-color] duration-100 last:border-b-none hover:bg-accent-blue/15',
              i === activeSuggestion && 'bg-accent-blue/15',
            )}
            onMouseDown={() => onSelect(s)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onSelect(s);
              }
            }}
          >
            <span className="text-[13px] shrink-0 text-text-muted">&#128193;</span>
            <span className="font-mono text-[13px] text-text-primary font-medium whitespace-nowrap overflow-hidden text-ellipsis flex-1 min-w-0">
              {name}
            </span>
            <span className="font-mono text-[11px] text-text-muted whitespace-nowrap shrink-0 ml-1">
              {parent}
            </span>
          </div>
        );
      })
    )}
  </div>
);
