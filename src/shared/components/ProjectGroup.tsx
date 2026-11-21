import type { DraggableSyntheticListeners } from '@dnd-kit/core';
import React from 'react';

import { cn } from '@/lib/utils';
import {
  ChevronRightIcon,
  ListChecksIcon,
  MoreVerticalIcon,
  PlusIcon,
  TrashIcon,
} from '@/shared/components/icons';
import { getAvatarStyle, getProjectInitials } from '@/shared/utils/projectAvatar';

import HoverActionSlot from './HoverActionSlot';

interface ProjectGroupActions {
  /** 折叠/展开切换。点击 header 主体或 chevron 按钮均触发 */
  onToggle: () => void;
  /** 头部 + 按钮：默认语义 = New Worktree */
  onAddWorktree?: () => void;
  /** Hover 槽位：在 IDE 中打开。caller 决定是否提供 */
  onOpenIde?: () => void;
  /** Hover 槽位：弹出 Git 下拉菜单（Commit/Push/Pull/...） */
  onGitMenu?: (e: React.MouseEvent) => void;
  /** Hover 槽位：打开本项目的 Tasks（design §4.2c）。caller 决定是否提供 */
  onOpenTasks?: () => void;
  /** Hover 槽位：移除项目 */
  onRemove?: () => void;
  /** 右键菜单 */
  onContextMenu?: (e: React.MouseEvent) => void;
}

interface ProjectGroupProps {
  /** 用于派生 avatar 与首字母 */
  name: string;
  /**
   * 用户在 ProjectSettingsDialog 中指定的 avatar 覆盖色，
   * `null/undefined` 表示由 name 的 DJB2 hash 兜底。
   */
  avatarColor?: string | null;
  /** 是否展开 */
  expanded: boolean;
  /** 项目头与子行的交互回调（折叠 / 右键 / hover 动作槽） */
  actions: ProjectGroupActions;
  /** 自定义 IDE 图标（src）。caller 通常通过 getIdeIconByCommand 提供 */
  ideIconSrc?: string;
  /** 项目 hover 时除 IDE/Git/Trash 之外要追加的按钮（保留扩展位） */
  headerExtra?: React.ReactNode;
  /** 强制显示 hover 槽位（如 Git 下拉打开期间） */
  forceShowActions?: boolean;
  /**
   * 拖拽把手（`dnd-kit` 的 `setActivatorNodeRef`）：只有项目头能发起拖动。
   *
   * 只收 `listeners`（指针），**不收** `attributes`：后者会给这个 div 再套一层
   * `role`/`tabIndex`/键盘激活键，而项目头自己已经有 `role="button"` 与 Enter/Space
   * 折叠语义 —— 两套键盘约定叠在同一个节点上，空格键到底该折叠还是该开始拖动就说不清了。
   *
   * 因为不收 `attributes`，dnd-kit 的 `KeyboardSensor` 注入的 `onKeyDown` 也随之消失：
   * 项目列表**只支持指针拖拽**。注册了却无人消费的传感器是死配置（`useSensors` 里
   * 的 `KeyboardSensor` 已同步移除），两边必须一起说真话。
   */
  dragHandleRef?: (node: HTMLElement | null) => void;
  /**
   * 把手的指针监听器（dnd-kit `listeners` 的真实类型）。
   *
   * 收窄成 `DraggableSyntheticListeners` 而不是 `HTMLAttributes`：后者能塞进 `children` /
   * `style` / 任意 `on*`，一个误传就能让「拖拽把手」变成「整行行为覆写」的入口。
   */
  dragHandleProps?: DraggableSyntheticListeners;
  /** 展开后的 session 行内容 */
  children?: React.ReactNode;
}

interface HeaderActionButtonProps {
  title: string;
  onClick?: (e: React.MouseEvent) => void;
  hoverColor?: string;
  children: React.ReactNode;
}

const HeaderActionButton: React.FC<HeaderActionButtonProps> = ({
  title,
  onClick,
  hoverColor,
  children,
}) => (
  <button
    type="button"
    title={title}
    className="text-text-muted p-1 rounded-md hover:bg-bg-hover transition shrink-0"
    onClick={(e) => {
      e.stopPropagation();
      onClick?.(e);
    }}
    onFocus={(e) => {
      if (hoverColor) (e.currentTarget as HTMLElement).style.color = hoverColor;
    }}
    onBlur={(e) => {
      (e.currentTarget as HTMLElement).style.color = '';
    }}
    onMouseOver={(e) => {
      if (hoverColor) (e.currentTarget as HTMLElement).style.color = hoverColor;
    }}
    onMouseOut={(e) => {
      (e.currentTarget as HTMLElement).style.color = '';
    }}
  >
    {children}
  </button>
);

const ProjectGroup: React.FC<ProjectGroupProps> = ({
  name,
  avatarColor,
  expanded,
  actions,
  ideIconSrc,
  headerExtra,
  forceShowActions = false,
  dragHandleRef,
  dragHandleProps,
  children,
}) => {
  const avatarStyle = getAvatarStyle({ name, color: avatarColor });
  const initials = getProjectInitials(name);

  return (
    // 项目卡容器（2026-11-21 H1「唯一高亮」定案，废止方案 C 的岛式容器）：根节点的
    // 底色/描边/hover 换档由 `ProjectItem` / `ConnectionProjectCard` 负责并记录，本组件
    // 只负责行几何（头行 / 展开区缩进）。非当前项目零装饰，头行 `mx-1 mt-1` 的缩进
    // 仍然保留 —— hot 块的内缩与全员行位置由它统一对齐。
    //
    // 分隔史：2026-10-27 定案项目之间不画横杠（4% 白不可见）；方案 C 交由岛间距承担；
    // H1 起分隔职责 = 统一间距（`mb-2.5`）+「只有当前项目一块底」的对照，结论不变。
    //
    // 项目头**铺 hover 底**（2026-11-08 定案维持）：与单元行同一套 hover 反馈才一致；
    // 当年「经典滚动条占位留通高竖条」的前提随通栏消失而不成立。
    // 悬停的完整表达：头铺 hover 实底 + 动作槽淡入（同一时刻只说一件事）；块内 hover
    // 档由 hot 块的 `--color-bg-hover` 作用域覆盖自动切换（见 ProjectItem 注释）。
    // 菜单展开（forceShowActions）时也让 header 保持同一层实底，否则动作槽会变成孤立色块。
    //
    // `group/proj` 挂在**项目头这一行**（2026-11-08 用户定案）：挂在整张卡外层时，
    // hover 到展开的 local / 会话行也会命中命名组，于是「鼠标只是路过会话」项目工具栏
    // 就冒出来。收窄到 header 行后，动作槽与 pill 的 hover 门只认项目头自己。
    // 键盘聚焦用 `ring-inset`：环画在行内，不会被任何祖先的圆角/裁剪吃掉。
    <div data-testid="project-group-root">
      <div
        ref={dragHandleRef}
        role="button"
        tabIndex={0}
        // 拖拽把手只在**项目头**（不是整张卡）：整卡可拖时，点会话行 / 工作树行时手一抖
        // 就变成「拖动了整个项目」，卡片会被抬起并跟手 —— 用户看到的是「项目块自己飘了」。
        {...dragHandleProps}
        className={cn(
          // `pr-7` 给常驻折叠箭头让位（H1 定案：折叠 affordance 不进 hover 槽，见 slot 处注释），
          // 名字在箭头前截断。
          'group/proj flex items-center gap-2 mx-1 mt-1 pl-1.5 pr-7 py-[5px] rounded-md cursor-pointer relative hover:bg-bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-blue',
          forceShowActions && 'bg-bg-hover',
        )}
        onClick={actions.onToggle}
        onKeyDown={(e) => {
          // 折叠是本节点**唯一**的键盘语义：Enter/Space 展开/收起。
          // 展开 `dragHandleProps` 之后再写这一行，于是即使调用方误传了 `onKeyDown`
          // （dnd-kit 的键盘激活就在 `attributes` 里，本项目不传），也不会把折叠顶掉 ——
          // 「空格到底是折叠还是开始拖动」在构造上只有一个答案。
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            actions.onToggle();
          }
        }}
        onContextMenu={actions.onContextMenu}
        data-testid="project-group-header"
      >
        {/* 方案 C：20px 无描边色块（色彩身份留在 color + 淡底），字重降档 ——
            旧 28px 描边方块是最重的「模板感」来源。 */}
        <span
          data-testid="project-group-avatar"
          className="w-5 h-5 rounded-md flex items-center justify-center text-[0.75em] font-medium shrink-0 uppercase"
          style={{
            color: avatarStyle.color,
            backgroundColor: avatarStyle.backgroundColor,
          }}
          aria-hidden="true"
        >
          {initials}
        </span>
        <span className="flex-1 min-w-0 text-[var(--font-size)] font-medium text-text-primary truncate">
          {name}
        </span>
        {/* 计数已移除（2026-11-20 定案）：头行右侧只保留 hover 动作槽 ——
            同一位置只说一件事，动作槽淡入时无需再让位给计数 */}

        {/* 统一 HoverActionSlot：hover 时出现，不消耗 flex 空间；用与 header hover 一致的实底
            压住项目名，不画圆角、阴影或额外内边距，避免浮块。
            `right-7` 为右侧常驻折叠箭头让位（H1 定案，见 slot 后的独立按钮注释）。 */}
        <HoverActionSlot
          testId="project-group-actions"
          group="proj"
          forceShow={forceShowActions}
          rightClassName="right-7"
          className="gap-0.5"
        >
          {actions.onOpenIde ? (
            <HeaderActionButton
              title="Open in IDE"
              onClick={actions.onOpenIde}
              hoverColor="#61afef"
            >
              {ideIconSrc ? (
                <img src={ideIconSrc} className="w-3.5 h-3.5 object-contain block" alt="" />
              ) : (
                <MoreVerticalIcon size={13} />
              )}
            </HeaderActionButton>
          ) : null}
          {/* 「Open Tasks」在 Git 菜单之前：它是项目级入口，与「Open in IDE」同一层语义
              （「拿这个项目做点什么」），比 Git 的单次动作更常点。 */}
          {actions.onOpenTasks ? (
            <HeaderActionButton title="Open Tasks" onClick={actions.onOpenTasks}>
              <ListChecksIcon size={13} />
            </HeaderActionButton>
          ) : null}
          {actions.onGitMenu ? (
            <HeaderActionButton title="Git actions" onClick={actions.onGitMenu}>
              <MoreVerticalIcon size={13} />
            </HeaderActionButton>
          ) : null}
          {actions.onRemove ? (
            <HeaderActionButton
              title="Remove project"
              onClick={actions.onRemove}
              hoverColor="#f85149"
            >
              <TrashIcon size={13} />
            </HeaderActionButton>
          ) : null}
          {headerExtra}
          {actions.onAddWorktree ? (
            <HeaderActionButton title="New Worktree" onClick={actions.onAddWorktree}>
              <PlusIcon size={15} />
            </HeaderActionButton>
          ) : null}
        </HoverActionSlot>
        {/* 折叠箭头**常驻**（2026-11-21 H1 定案，修订 2026-11-08「动作槽收编一切」）：
            折叠/展开是头行唯一的静态 affordance，藏进 hover 槽意味着非悬停时折叠态与
            展开态长得一模一样（原型对比实证）。动作槽右移让位（right-7），名字在
            `pr-7` 处截断。箭头自身不铺底常显；hover 反馈 = 图标变色 + bg-hover 底
            （行已悬停时同色，靠变色区分）。 */}
        <button
          type="button"
          title={expanded ? 'Collapse' : 'Expand'}
          aria-expanded={expanded}
          className="absolute right-1.5 top-1/2 flex h-[21px] w-[21px] -translate-y-1/2 items-center justify-center rounded-md bg-transparent border-none text-text-muted transition hover:bg-bg-hover hover:text-text-primary cursor-pointer shrink-0"
          onClick={(e) => {
            e.stopPropagation();
            actions.onToggle();
          }}
        >
          <ChevronRightIcon
            size={15}
            className={cn('transition-transform duration-150', expanded && 'rotate-90')}
          />
        </button>
      </div>
      {/* 展开区：相对块左右各缩 4px（行不再自带 `mx-1.5`，缩进由这里统一给） */}
      {expanded ? <div className="px-1 pb-1">{children}</div> : null}
    </div>
  );
};

export default React.memo(ProjectGroup);
