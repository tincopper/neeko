import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { cn } from '@/lib/utils';
import { LucideIcon } from '@/shared/components/icons';
import { computeContextMenuPosition } from '@/shared/utils/contextMenuPosition';

interface ContextMenuItemBase {
  separator?: false;
  label: string;
  shortcut?: string;
  danger?: boolean;
  icon?: LucideIcon;
}

/**
 * 菜单项。
 *
 * `disabled: true` 与 `action` 在类型上**互斥**：禁用的项不允许带动作，启用的项必须带动作。
 * 这比「`action` 必填 + 禁用的项编一个 `() => undefined`」诚实 —— 后者把「点了没反应」
 * 从数据层面做成了合法形态（2026-12-09 分支菜单的 `Delete` 就是这么来的）。
 */
export type ContextMenuItem =
  | { separator: true }
  | (ContextMenuItemBase & { disabled: true; action?: never })
  | (ContextMenuItemBase & { disabled?: false; action: () => void });

interface ContextMenuProps {
  items: ContextMenuItem[];
  position: { x: number; y: number };
  onClose: () => void;
}

const ContextMenu: React.FC<ContextMenuProps> = ({ items, position, onClose }) => {
  const menuRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [onClose]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [onClose]);

  // 量真实尺寸（而非按 items.length 估算）：估算会把长菜单误判为「放不下」，
  // 结果把菜单永远夹到屏幕顶部 —— 看起来像「不跟随鼠标」。
  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    setSize((prev) =>
      prev && prev.width === rect.width && prev.height === rect.height
        ? prev
        : { width: rect.width, height: rect.height },
    );
  }, [items]);

  const pos = useMemo(
    () =>
      computeContextMenuPosition({
        anchor: position,
        size,
        itemCount: items.length,
        viewport: { width: window.innerWidth, height: window.innerHeight },
      }),
    [position, size, items.length],
  );

  // portal 到 body：菜单可能从深层容器（dock 面板，祖先常带 transform/overflow-hidden）
  // 触发——树内渲染时 fixed 定位会被祖先 containing block 劫持并裁剪，菜单不可见。
  // 与 tooltips(parent: body)/popover/dialog 等 app 浮层惯例一致。
  // max-height + overflow-y：超长时改为滚动而非溢出视口；首帧先隐藏，量完尺寸再显示，
  // 避免先画在错误位置再跳动。
  return createPortal(
    <div
      ref={menuRef}
      data-testid="context-menu"
      className="fixed bg-bg-tertiary border border-border rounded-lg min-w-[210px] z-[10000] shadow-xl overflow-hidden py-1"
      style={{
        left: pos.left,
        top: pos.top,
        visibility: size ? 'visible' : 'hidden',
        maxHeight: 'calc(100vh - 8px)',
        overflowY: 'auto',
      }}
    >
      {items.map((item, idx) =>
        item.separator === true ? (
          <div key={idx} className="h-px bg-border/70 my-1 mx-1" />
        ) : (
          <div
            key={idx}
            role="menuitem"
            tabIndex={-1}
            aria-disabled={item.disabled ? true : undefined}
            className={cn(
              'flex items-center gap-2 mx-1 px-2 py-1 rounded-sm text-ui text-text-primary cursor-pointer transition-colors duration-100 select-none hover:bg-bg-hover',
              item.danger && 'text-accent-red hover:bg-accent-red/15',
              item.disabled && 'opacity-40 cursor-default pointer-events-none',
            )}
            onClick={() => {
              if (!item.disabled) {
                item.action();
                onClose();
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                if (!item.disabled) {
                  item.action();
                  onClose();
                }
              }
            }}
          >
            {item.icon && <item.icon size={13} className="shrink-0 opacity-65" />}
            <span className="flex-1">{item.label}</span>
            {item.shortcut && (
              <span className="text-micro text-text-muted ml-4 font-mono">{item.shortcut}</span>
            )}
          </div>
        ),
      )}
    </div>,
    document.body,
  );
};

export default React.memo(ContextMenu);
