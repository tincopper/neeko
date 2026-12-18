/**
 * FilesPanel 的两套右键菜单渲染（工作区节点 / 外部库节点）。
 *
 * 抽成独立组件只为守 `FilesPanel.tsx` 的 300 行 ratchet；两套菜单**语义不同**，
 * 不可合并：
 * - 工作区节点：由 `useFileContextMenu` 按节点种类 + 项目能力构造（含新建/重命名/删除）；
 * - 外部库节点：IDEA 式只读操作集（打开 / 复制 / 定位 / 重新加载 / 重新探测），
 *   变更类动作在外部库语义下不存在。
 */
import ContextMenu, { type ContextMenuItem } from '@/shared/components/ContextMenu';
import type { FileNode } from '@/shared/types';

interface MenuAnchor {
  position: { x: number; y: number };
}

interface FilesPanelContextMenusProps {
  /** 工作区节点菜单上下文（null = 未打开）；菜单项按节点现算。 */
  workspaceNode: (MenuAnchor & { node: FileNode }) | null;
  buildWorkspaceItems: (node: FileNode) => ContextMenuItem[];
  onCloseWorkspace: () => void;
  /** 外部库节点菜单（null = 未打开）。 */
  external: (MenuAnchor & { items: ContextMenuItem[] }) | null;
  onCloseExternal: () => void;
}

function FilesPanelContextMenus({
  workspaceNode,
  buildWorkspaceItems,
  onCloseWorkspace,
  external,
  onCloseExternal,
}: FilesPanelContextMenusProps) {
  return (
    <>
      {workspaceNode && (
        <ContextMenu
          items={buildWorkspaceItems(workspaceNode.node)}
          position={workspaceNode.position}
          onClose={onCloseWorkspace}
        />
      )}
      {external && (
        <ContextMenu
          items={external.items}
          position={external.position}
          onClose={onCloseExternal}
        />
      )}
    </>
  );
}

export default FilesPanelContextMenus;
