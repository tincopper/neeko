import ContextMenu from '@/shared/components/ContextMenu';

import type { BranchContextMenuController } from '../hooks/useBranchContextMenu';

import { BranchActionDialogs } from './BranchActionDialogs';

/**
 * 渲染 `useBranchContextMenu` 持有的分支右键菜单 + 动作对话框。
 * Git Log 面板宿主只需实例化控制器、把 `openMenu` 交给 ref 侧边栏，
 * 再渲染本组件（紧邻 `CommitContextMenuHost`）。
 * handlers 为 null（无 commands）时不渲染对话框——其提交面不存在。
 */
export function BranchContextMenuHost({
  menu,
  items,
  closeMenu,
  dialog,
  closeDialog,
  handlers,
}: BranchContextMenuController) {
  return (
    <>
      {menu ? <ContextMenu items={items} position={menu.position} onClose={closeMenu} /> : null}
      {handlers ? (
        <BranchActionDialogs dialog={dialog} onClose={closeDialog} handlers={handlers} />
      ) : null}
    </>
  );
}
