/**
 * IDEA-like Quick Open palette (Goto File / Recent Files).
 */
import React, { memo, useEffect, useRef } from 'react';

import { cn } from '@/lib/utils';
import { useOverlayStore } from '@/shared/store/overlayStore';
import { fileIconSrc } from '@/shared/utils/fileIcons';
import { Dialog, DialogContent, DialogTitle } from '@/ui/Dialog';

import { QUICK_OPEN_OVERLAY_ID, quickOpenTitle, useQuickOpenStore } from './store/quickOpenStore';
import type { QuickOpenItem } from './store/quickOpenStore';

interface QuickOpenItemRowProps {
  item: QuickOpenItem;
  index: number;
  selected: boolean;
  onSelect: (index: number) => void;
  onConfirm: () => void | Promise<void>;
}

/**
 * 单个候选项（纯展示）：类型图标 + 主/副两行文本。
 *
 * 选中态与确认都通过 props 上抛 —— 行本身不读写 store，便于单独渲染与测试。
 */
const QuickOpenItemRow = memo(function QuickOpenItemRow({
  item,
  index,
  selected,
  onSelect,
  onConfirm,
}: QuickOpenItemRowProps) {
  return (
    <button
      type="button"
      data-idx={index}
      role="option"
      aria-selected={selected}
      className={cn(
        'w-full text-left px-3 py-2 flex items-start gap-2 cursor-pointer border-0 bg-transparent',
        selected ? 'bg-accent-blue/15 text-text-primary' : 'text-text-secondary hover:bg-bg-hover',
      )}
      onMouseEnter={() => onSelect(index)}
      onClick={() => {
        onSelect(index);
        void onConfirm();
      }}
    >
      <img src={fileIconSrc(item.label)} alt="" className="h-3.5 w-3.5 shrink-0 mt-0.5" />
      <span className="min-w-0 flex-1 flex flex-col gap-0.5">
        <span className="text-[13px] font-medium truncate">{item.label}</span>
        {item.description && item.description !== item.label ? (
          <span className="text-[11px] text-text-muted truncate font-mono">{item.description}</span>
        ) : null}
      </span>
    </button>
  );
});

export function QuickOpenPalette() {
  const open = useQuickOpenStore((s) => s.open);
  const mode = useQuickOpenStore((s) => s.mode);
  const query = useQuickOpenStore((s) => s.query);
  const items = useQuickOpenStore((s) => s.items);
  const selectedIndex = useQuickOpenStore((s) => s.selectedIndex);
  const loading = useQuickOpenStore((s) => s.loading);
  const setQuery = useQuickOpenStore((s) => s.setQuery);
  const moveSelection = useQuickOpenStore((s) => s.moveSelection);
  const selectIndex = useQuickOpenStore((s) => s.setSelectedIndex);
  const confirm = useQuickOpenStore((s) => s.confirm);
  const closePalette = useQuickOpenStore((s) => s.closePalette);

  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // 兜底：palette 在打开状态下被卸载（HMR/未来条件渲染）时清除自身 overlay id，
  // 避免 overlayStore.count 永久 >0 导致 Browser webview 一直隐藏。
  useEffect(() => {
    return () => useOverlayStore.getState().setOverlayOpen(QUICK_OPEN_OVERLAY_ID, false);
  }, []);

  useEffect(() => {
    if (open) {
      // Defer focus so dialog portal mounts
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  useEffect(() => {
    const el = listRef.current?.querySelector(`[data-idx="${selectedIndex}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [selectedIndex]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      moveSelection(1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      moveSelection(-1);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      void confirm();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closePalette();
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!v) closePalette();
      }}
    >
      <DialogContent
        className="max-w-[560px] p-0 gap-0 overflow-hidden"
        showCloseButton={false}
        data-quick-open
        onKeyDown={onKeyDown}
        onOpenAutoFocus={(e) => e.preventDefault()}
      >
        <DialogTitle className="sr-only">{quickOpenTitle(mode)}</DialogTitle>
        <div className="px-3 pt-3 pb-2 border-b border-border">
          <div className="text-[11px] uppercase tracking-wide text-text-muted mb-1.5 px-0.5">
            {quickOpenTitle(mode)}
            {loading ? ' · loading…' : ''}
          </div>
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={mode === 'gotoFile' ? 'Type a file name…' : 'Filter recent files…'}
            className={cn(
              'w-full px-3 py-2 rounded-md text-[13px]',
              'bg-bg-primary border border-border text-text-primary',
              'placeholder:text-text-muted outline-none focus:border-accent-blue',
            )}
            autoComplete="off"
            spellCheck={false}
          />
        </div>
        <div ref={listRef} className="max-h-[min(360px,50vh)] overflow-y-auto py-1" role="listbox">
          {items.length === 0 ? (
            <div className="px-4 py-6 text-center text-[13px] text-text-muted">
              {loading ? 'Indexing project files…' : 'No matches'}
            </div>
          ) : (
            items.map((item, index) => (
              <QuickOpenItemRow
                key={item.id}
                item={item}
                index={index}
                selected={index === selectedIndex}
                onSelect={selectIndex}
                onConfirm={confirm}
              />
            ))
          )}
        </div>
        <div className="px-3 py-1.5 border-t border-border text-[10px] text-text-muted flex gap-3">
          <span>↑↓ navigate</span>
          <span>↵ open</span>
          <span>esc close</span>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export default QuickOpenPalette;
