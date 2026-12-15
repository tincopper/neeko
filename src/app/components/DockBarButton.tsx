import React, { useCallback, useEffect, useRef } from 'react';

import { dockPanelIcons, dockPanelRegistry } from '@/app/dock/registry';
import { consumePendingFocus } from '@/app/hooks/dockBarFocusHandoff';
import { cn } from '@/lib/utils';
import { isViewVisible, type DockSlot, type ViewKey } from '@/shared/dock';
import { useAppViewStore } from '@/shared/store/appViewStore';
import { useDockStore } from '@/shared/store/dockStore';
import { useProjectStore } from '@/shared/store/projectStore';
import { useUiStateStore } from '@/shared/store/uiStateStore';
import { selectZoneRuntime } from '@/shared/ui-scope';
import { Badge } from '@/ui/Badge';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/ui/Tooltip';

/**
 * `Alt` + 方向键换边的**唯一**键位来源。
 *
 * `keydown` 的判据（`key` / 目标槽）与 `aria-keyshortcuts` 的文案（`shortcut`）都从这张表
 * 派生 —— 手写两处会出现「读屏宣布 Alt+→、实际只认 Alt+←」的静默漂移，而这正好是
 * 键盘用户唯一能用的换边方式。
 */
export const DOCK_BAR_MOVE_BINDINGS = [
  { key: 'ArrowLeft', slot: 'left', shortcut: 'Alt+ArrowLeft' },
  { key: 'ArrowRight', slot: 'right', shortcut: 'Alt+ArrowRight' },
] as const satisfies readonly { key: string; slot: DockSlot; shortcut: string }[];

/** WAI-ARIA：多个快捷键以空格分隔。 */
export const DOCK_BAR_MOVE_SHORTCUTS = DOCK_BAR_MOVE_BINDINGS.map((b) => b.shortcut).join(' ');

interface DockBarButtonProps {
  view: ViewKey;
  side?: DockSlot;
  /**
   * 键盘等价操作（Alt+←/→ 换边）。与拖拽走**同一个** app 层入口：
   * 能力拒绝时的提示只在那里实现一次，按钮不自己判断能不能移。
   */
  onMove?: (view: ViewKey, slot: DockSlot) => void;
  /**
   * `activation.kind === 'openTab'` 的点击入口（找已有 / 新建 + 停靠）。
   *
   * **注入**而不是在按钮里 import feature 域：按钮只认识「有个视图被点了」，
   * 「打开哪种 tab、落到哪个宿主」是 app 层的端口（与 `onMove` 同构）。
   */
  onOpenTab?: (view: ViewKey, slot: DockSlot) => void;
  /**
   * 本栏槽位宿主**前台**的 tab 种类（`null` = 本栏没在显示停靠 tab）。
   * 种类入口（`openTab`）的选中态：它们不进 zone，只能由「本栏宿主正在显示这一种」派生。
   * 由 app 层注入一条值而不是谓词 —— 选中态就只剩一次比较。
   *
   * 必填（允许 `null`）：两种「没有」的拼法（缺省 / null）会让「忘了传」退化成静默不亮；
   * 必填后漏传是 `tsc` 报错。
   */
  frontTabKind: string | null;
}

const DockBarButton: React.FC<DockBarButtonProps> = ({
  view,
  side = 'right',
  onMove,
  onOpenTab,
  frontTabKind,
}) => {
  const def = dockPanelRegistry[view];
  const activation = def?.activation;

  // 选中态 = 「**当前项目**的某个槽正在显示它」。项目身份必须单独订阅：切项目而没有任何
  // zone 写入时，只订阅 dock store 不会重算。
  const activeProjectId = useProjectStore((s) => s.activeProjectId);
  const dockActive = useUiStateStore((s) =>
    isViewVisible(selectZoneRuntime(s, activeProjectId), view),
  );
  // 中心视图（host:'none'）永不进 zone：它的选中态由 appViewStore 给出
  const appViewActive = useAppViewStore((s) =>
    activation?.kind === 'appView' ? s.appView === activation.view : false,
  );
  // 种类入口同样不进 zone：选中态 = **本栏**宿主前台正是这个种类。中心区的前台 tab 不参与 ——
  // 中间的 chat / terminal 不是「这一栏被打开」，否则图标在右栏收起时也会常亮。
  const tabKindActive = activation?.kind === 'openTab' && frontTabKind === activation.tabKind;
  const isActive =
    activation?.kind === 'appView'
      ? appViewActive
      : activation?.kind === 'openTab'
        ? tabKindActive
        : dockActive;

  const toggleView = useDockStore((s) => s.toggleView);

  const buttonRef = useRef<HTMLButtonElement>(null);

  // 键盘换边的焦点交接（模块级单次消费）。换边后本按钮在**另一条栏**重新挂载，原 DOM
  // 连同焦点一起被卸载 —— 不交接的话连按两次方向键就再也对不上目标。只有键盘路径会
  // 登记（拖拽不抢焦点，见 useDockBarMove）。
  useEffect(() => {
    if (!consumePendingFocus(view)) return;
    buttonRef.current?.focus();
  }, [view]);

  const handleClick = useCallback(() => {
    // openTab 不能走 store 的 toggleView：打开 tab 是 app 层的端口（store 不持有 tab 空间）
    if (activation?.kind === 'openTab') {
      onOpenTab?.(view, side);
      return;
    }
    // toggleZone / appView 两族都由 store 统一分发（含互相排斥的中心视图语义）
    toggleView(view);
  }, [activation?.kind, onOpenTab, side, toggleView, view]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (!e.altKey || !onMove) return;
      const binding = DOCK_BAR_MOVE_BINDINGS.find((b) => b.key === e.key);
      // 已在目标栏：方向键是 no-op（否则「移到同槽且不带下标」会被解释成追加到末尾）
      if (!binding || binding.slot === side) return;
      e.preventDefault();
      onMove(view, binding.slot);
    },
    [onMove, side, view],
  );

  if (!def) return null;

  const Icon = dockPanelIcons[def.icon];
  const movable = def.movable !== false;
  // 类型 + 可拖动提示：读屏用户需要知道这是哪种图标、能不能挪（键盘等价写在 aria-keyshortcuts）
  const kindLabel =
    def.host === 'none' ? (activation?.kind === 'openTab' ? 'tab entry' : 'app view') : 'panel';
  const ariaLabel = movable
    ? `${def.title} — ${kindLabel}, draggable (Alt+Arrow moves to the other side)`
    : `${def.title} — ${kindLabel}`;

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          ref={buttonRef}
          onClick={handleClick}
          onKeyDown={handleKeyDown}
          className={cn(
            'relative w-11 h-11 flex items-center justify-center',
            'text-text-secondary hover:text-text-primary transition-colors duration-150',
            'focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-blue',
          )}
          aria-label={ariaLabel}
          aria-keyshortcuts={movable ? DOCK_BAR_MOVE_SHORTCUTS : undefined}
        >
          <span
            className={cn(
              'flex items-center justify-center w-8 h-8 rounded-md',
              'hover:bg-bg-hover',
              isActive && 'bg-bg-selected text-text-primary',
            )}
          >
            {Icon ? <Icon className="h-5 w-5" /> : <span>{def.title[0]}</span>}
          </span>
          <Badge
            variant="secondary"
            className={cn(
              'absolute -right-0.5 -top-0.5 h-4 min-w-4 px-1 text-[10px] leading-none',
              'hidden',
            )}
          >
            0
          </Badge>
        </button>
      </TooltipTrigger>
      <TooltipContent side={side === 'left' ? 'right' : 'left'} sideOffset={8}>
        <p>{def.title}</p>
      </TooltipContent>
    </Tooltip>
  );
};

export default React.memo(DockBarButton);
