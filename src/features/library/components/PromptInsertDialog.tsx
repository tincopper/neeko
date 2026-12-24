import { CornerDownLeft, Search, Terminal, X } from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';

import { useLibraryStore } from '@/features/library/store/libraryStore';
import { cn } from '@/lib/utils';
import { useListHighlightNavigation } from '@/shared/hooks/useListHighlightNavigation';
import { handBackInsertFocus, useInsertOpenerFocus } from '@/shared/inputs/insertOpenerFocus';
import type { PromptInsertTarget, PromptResource } from '@/shared/types/library';
import { filterPromptsByQuery } from '@/shared/utils/promptQuery';
import { Dialog, DialogContent, DialogTitle } from '@/ui/Dialog';

interface PromptInsertDialogProps {
  /** Called when the user confirms a prompt to insert. */
  onInsert: (prompt: PromptResource, target?: PromptInsertTarget) => void;
}

const PromptInsertDialog: React.FC<PromptInsertDialogProps> = React.memo(({ onInsert }) => {
  const open = useLibraryStore((s) => s.insertOpen);
  const closeInsert = useLibraryStore((s) => s.closeInsert);
  const prompts = useLibraryStore((s) => s.prompts);
  const refreshPrompts = useLibraryStore((s) => s.refreshPrompts);

  const [query, setQuery] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  const filtered = useMemo(() => filterPromptsByQuery(prompts, query), [prompts, query]);
  const {
    index: highlightIdx,
    selectIndex,
    reset: resetHighlight,
    handleNavKeyDown,
  } = useListHighlightNavigation(filtered.length);
  const { rememberOpener, consumeOpener } = useInsertOpenerFocus();

  // 打开前记住焦点所在元素（投递时交还，让「插入当前」命中用户真正在用的输入框）。
  // 只在 open 翻转时捕获：prompts 加载完成会重跑下面的 effect，那时焦点已在搜索框上。
  useEffect(() => {
    if (open) rememberOpener();
  }, [open, rememberOpener]);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    resetHighlight();
    if (prompts.length === 0) {
      void refreshPrompts();
    }
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [open, prompts.length, refreshPrompts, resetHighlight]);

  const deliver = useCallback(
    (prompt: PromptResource, target: PromptInsertTarget) => {
      const opener = consumeOpener();
      // 同步卸载对话框：Radix 模态的焦点陷阱会把焦点锁在对话框内，不同步关掉它就无法把
      // 焦点还给「打开前聚焦的输入框」（焦点文本控件插入依赖焦点）。
      flushSync(() => closeInsert());
      handBackInsertFocus(opener);
      onInsert(prompt, target);
    },
    [onInsert, closeInsert, consumeOpener],
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLElement>) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeInsert();
        return;
      }
      // ↑↓ 移动高亮（含到尾回绕）；Enter 确认：Shift+Enter 显式插终端，否则插当前输入。
      handleNavKeyDown(e, (ev) => {
        const prompt = filtered[highlightIdx];
        if (prompt) deliver(prompt, ev.shiftKey ? 'terminal' : 'current');
      });
    },
    [filtered, highlightIdx, deliver, closeInsert, handleNavKeyDown],
  );

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!v) closeInsert();
      }}
    >
      <DialogContent
        className="max-w-[520px] p-0 gap-0 overflow-hidden"
        showCloseButton={false}
        onKeyDown={handleKeyDown}
        onOpenAutoFocus={(e) => e.preventDefault()}
      >
        <DialogTitle className="sr-only">Insert Prompt</DialogTitle>
        <div className="px-3 pt-3 pb-2 border-b border-border">
          <div className="relative">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-text-muted" />
            <input
              ref={inputRef}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                resetHighlight();
              }}
              placeholder="Search prompts by name, slash, tag…"
              className={cn(
                'w-full h-8 pl-8 pr-8 text-[var(--font-size)] rounded-md',
                'bg-bg-primary border border-border text-text-primary',
                'outline-none focus:border-accent-blue placeholder:text-text-muted',
              )}
              autoComplete="off"
              spellCheck={false}
            />
            {query && (
              <button
                type="button"
                aria-label="Clear search"
                className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 rounded text-text-muted hover:text-text-primary"
                onClick={() => {
                  setQuery('');
                  resetHighlight();
                }}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
        <div className="max-h-[min(320px,45vh)] overflow-y-auto py-1">
          {filtered.length === 0 ? (
            <div className="px-4 py-6 text-center text-[var(--font-size)] text-text-muted">
              {prompts.length === 0 ? 'No prompts yet' : 'No matches'}
            </div>
          ) : (
            filtered.map((prompt, idx) => (
              <button
                key={prompt.id}
                type="button"
                className={cn(
                  'w-full text-left px-3 py-2 flex items-center gap-2.5 cursor-pointer',
                  idx === highlightIdx
                    ? 'bg-accent-blue/15 text-text-primary'
                    : 'text-text-secondary hover:bg-bg-hover',
                )}
                onMouseEnter={() => selectIndex(idx)}
                onClick={() => {
                  selectIndex(idx);
                  deliver(prompt, 'current');
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  selectIndex(idx);
                  deliver(prompt, 'terminal');
                }}
                title="Left-click: insert to current input · Right-click / Shift+Enter: insert to terminal"
              >
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-1.5">
                    {prompt.slash && (
                      <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-bg-hover text-text-muted border border-border">
                        /{prompt.slash}
                      </span>
                    )}
                    <span className="text-[var(--font-size)] font-medium truncate">
                      {prompt.name}
                    </span>
                  </div>
                  {prompt.description && (
                    <div className="text-[11px] text-text-muted truncate mt-0.5">
                      {prompt.description}
                    </div>
                  )}
                </div>
                <CornerDownLeft className="h-3.5 w-3.5 text-text-muted shrink-0" />
              </button>
            ))
          )}
        </div>
        <div className="px-3 py-1.5 border-t border-border text-[10px] text-text-muted flex gap-3">
          <span>↑↓ navigate</span>
          <span>↵ insert to current</span>
          <span>
            <Terminal className="h-2.5 w-2.5 inline" /> ⇧↵ / right-click → terminal
          </span>
          <span>esc close</span>
        </div>
      </DialogContent>
    </Dialog>
  );
});

PromptInsertDialog.displayName = 'PromptInsertDialog';

export default PromptInsertDialog;
