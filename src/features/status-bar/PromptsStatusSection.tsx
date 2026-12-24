import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { usePromptInsert } from '@/features/library';
import { useLibraryStore } from '@/features/library/store/libraryStore';
import { cn } from '@/lib/utils';
import { AnchoredPopover } from '@/shared/components/AnchoredPopover';
import { MessageSquare } from '@/shared/components/icons';
import { useAppContext, useTerminalInsert } from '@/shared/contexts';
import { useListHighlightNavigation } from '@/shared/hooks/useListHighlightNavigation';
import { handBackInsertFocus, useInsertOpenerFocus } from '@/shared/inputs/insertOpenerFocus';
import { useProjectStore } from '@/shared/store/projectStore';
import type { PromptResource } from '@/shared/types/library';
import { filterPromptsByQuery } from '@/shared/utils/promptQuery';

/** 描述规则：description 优先，为空回退 content 首 120 字（换行转空格）。 */
function promptDescription(prompt: PromptResource): string {
  if (prompt.description) return prompt.description;
  return prompt.content.slice(0, 120).replace(/\n/g, ' ');
}

/** 排序：favorite 置顶 + lastUsedAt 倒序。 */
function sortPrompts(prompts: PromptResource[]): PromptResource[] {
  return [...prompts].sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    return (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0);
  });
}

/**
 * Status-bar prompts 快捷入口：下拉列出 library prompts，点击经变量渲染后
 * 插入到**当前激活的输入框**（焦点端口 → 焦点文本控件 → 激活的 composer / 编辑器 / 终端），
 * 不再写死终端、也不再强制切 tab。无 activeProjectId 时隐藏。
 */
export function PromptsStatusSection() {
  const activeProjectId = useProjectStore((s) => s.activeProject?.id ?? null);
  const prompts = useLibraryStore((s) => s.prompts);
  const { api } = useTerminalInsert();
  const { showToast } = useAppContext();

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const buttonRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const filtered = useMemo(
    () => filterPromptsByQuery(sortPrompts(prompts), query),
    [prompts, query],
  );
  const {
    index: highlightIdx,
    selectIndex,
    reset: resetHighlight,
    handleNavKeyDown,
  } = useListHighlightNavigation(filtered.length);
  const { rememberOpener, consumeOpener } = useInsertOpenerFocus();

  const handleInsertPrompt = useCallback(
    (prompt: PromptResource) => {
      // 成功静默（内容已直观落在输入框里），失败才 toast。
      if (api.insertToCurrentInput?.(prompt.content)) return;
      showToast('没有可插入的输入框', 'info');
    },
    [api, showToast],
  );
  const insert = usePromptInsert(handleInsertPrompt);

  const close = useCallback(() => {
    // 未投递就关闭：丢弃这次登记，否则下一次键盘打开会消费到上一次留下的过期元素。
    consumeOpener();
    setOpen(false);
    setQuery('');
  }, [consumeOpener]);

  const handleRowClick = useCallback(
    (prompt: PromptResource) => {
      const opener = consumeOpener();
      // 把「打开下拉前聚焦的元素」交还焦点并登记给仲裁：下拉自己占着焦点（搜索框），
      // 不能把此刻的 activeElement 当目标输入框。
      handBackInsertFocus(opener, () => inputRef.current?.blur());
      close();
      insert(prompt, 'current');
    },
    [close, consumeOpener, insert],
  );

  // 搜索框键盘：Enter 确认当前高亮项（无结果则无操作），上下键在结果内移动高亮（含到尾回绕）；
  // Esc 由文档级监听保持关闭。
  const handleSearchKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      handleNavKeyDown(e, () => {
        const prompt = filtered[highlightIdx];
        if (prompt) handleRowClick(prompt);
      });
    },
    [filtered, highlightIdx, handleNavKeyDown, handleRowClick],
  );

  // 打开时 prompts 为空则拉取一次；聚焦搜索框。（高亮重置在打开/输入事件里做，避免 effect 内 setState。）
  useEffect(() => {
    if (!open) return;
    if (prompts.length === 0) {
      void useLibraryStore.getState().refreshPrompts();
    }
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [open, prompts.length]);

  // Esc 关闭。
  useEffect(() => {
    if (!open) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      }
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [open, close]);

  if (!activeProjectId) return null;

  return (
    <div className="relative">
      <button
        ref={buttonRef}
        type="button"
        onMouseDown={() => {
          // 捕获必须发生在 mousedown：Chromium 的默认行为会把焦点移到按钮上，
          // 那时再读 activeElement 拿到的是 chip 自己。
          if (!open) rememberOpener();
        }}
        onClick={() => {
          if (open) {
            close();
            return;
          }
          resetHighlight();
          setOpen(true);
        }}
        className={cn(
          'relative flex items-center gap-1.5 hover:text-text-primary cursor-pointer',
          open ? 'text-text-primary' : '',
        )}
        title="Insert prompt to current input"
        data-testid="prompts-status-chip"
      >
        <MessageSquare size={12} className="shrink-0" />
        <span>Prompts</span>
      </button>

      <AnchoredPopover
        anchorRef={buttonRef}
        open={open}
        onClose={close}
        closeLabel="Close prompts"
        align="right"
      >
        <div
          data-prompts-dropdown
          data-testid="prompts-status-dropdown"
          className="w-80 bg-popover border border-border rounded-md shadow-lg py-1 text-xs text-text-primary"
        >
          <div className="px-2 pb-1">
            <input
              ref={inputRef}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                resetHighlight();
              }}
              onKeyDown={handleSearchKeyDown}
              placeholder="Search prompts…"
              data-testid="prompts-status-search"
              className={cn(
                'w-full h-7 px-2 text-xs rounded-md',
                'bg-bg-primary border border-border text-text-primary',
                'outline-none focus:border-accent-blue placeholder:text-text-muted',
              )}
              autoComplete="off"
              spellCheck={false}
            />
          </div>
          <div
            role="listbox"
            aria-label="Prompts"
            className="max-h-[min(320px,45vh)] overflow-y-auto py-1"
          >
            {filtered.length === 0 ? (
              <div
                data-testid="prompts-status-empty"
                className="px-4 py-6 text-center text-text-muted"
              >
                {prompts.length === 0 ? 'No prompts yet — create one in Library' : 'No matches'}
              </div>
            ) : (
              filtered.map((prompt, idx) => (
                <button
                  key={prompt.id}
                  type="button"
                  role="option"
                  aria-selected={idx === highlightIdx}
                  data-testid={`prompts-status-row-${prompt.id}`}
                  title={prompt.name}
                  onClick={() => handleRowClick(prompt)}
                  onMouseEnter={() => selectIndex(idx)}
                  className={cn(
                    'w-full text-left px-3 py-1.5 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-blue',
                    idx === highlightIdx ? 'bg-bg-hover' : 'hover:bg-bg-hover',
                  )}
                >
                  <div className="min-w-0">
                    <div className="truncate">{prompt.name}</div>
                    <div className="text-[11px] text-text-muted truncate mt-0.5">
                      {promptDescription(prompt)}
                    </div>
                  </div>
                </button>
              ))
            )}
          </div>
        </div>
      </AnchoredPopover>
    </div>
  );
}

export default PromptsStatusSection;
