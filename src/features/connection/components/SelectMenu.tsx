import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';
import { optionSecondary } from '@/ui/selection';

/** 下拉项：`id === null` 表示「None」。 */
export interface SelectMenuOption {
  id: string | null;
  label: string;
  /** 次级说明（agent 命令 / IDE 启动命令）。 */
  secondary?: string;
  /** 行首图标（AgentIcon / IDE 图标 img）。 */
  icon?: ReactNode;
}

interface SelectMenuProps {
  options: SelectMenuOption[];
  selectedId: string | null;
  onSelect: (id: string | null) => void;
}

/**
 * 连接对话框（SSH / WSL）共用的下拉面板：绝对定位的选项列表。
 *
 * 抽出来的理由是**同一段 JSX 在四个地方逐行重复**（两个对话框 × Agent / IDE），
 * 而它恰好是这些文件里最长的连续块 —— 任何一处改选中态配色都要抄四遍。
 * 触发按钮不在这里：两个对话框的按钮内容与内联样式不同，硬合并会引入条件分支。
 */
export function SelectMenu({ options, selectedId, onSelect }: SelectMenuProps) {
  return (
    <div className="absolute top-full mt-1 bg-bg-secondary border border-border rounded-md shadow-lg z-[100] overflow-hidden left-0 right-0 min-w-[unset]">
      {options.map((option) => {
        const selected = selectedId === option.id;
        return (
          <div
            key={option.id ?? '__none__'}
            role="option"
            tabIndex={0}
            aria-selected={selected}
            className={cn(
              'flex items-center gap-2.5 p-2.5 px-3 cursor-pointer transition-colors duration-150 hover:bg-bg-hover',
              selected && 'bg-accent-blue text-text-on-accent',
            )}
            onClick={() => onSelect(option.id)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onSelect(option.id);
              }
            }}
          >
            {option.icon}
            <span className="font-medium">{option.label}</span>
            {option.secondary ? (
              <span className={optionSecondary(selected)}>{option.secondary}</span>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
