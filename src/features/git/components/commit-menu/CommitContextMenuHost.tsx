import ContextMenu from '@/shared/components/ContextMenu';

import type { CommitContextMenuController } from '../../hooks/useCommitContextMenu';

import { CommitActionDialogs } from './CommitActionDialogs';

/**
 * Renders the shared `ContextMenu` at the pointer anchor plus the action dialogs
 * owned by `useCommitContextMenu`. Hosts (bottom Git log panel / History tab)
 * only need `const commitMenu = useCommitContextMenu(...)`, pass
 * `onCommitContextMenu={commitMenu.openMenu}` to the list, and render this host.
 */
export function CommitContextMenuHost({
  menu,
  items,
  closeMenu,
  dialog,
  closeDialog,
  submitNewBranch,
  submitNewTag,
  submitReset,
}: CommitContextMenuController) {
  return (
    <>
      {menu ? <ContextMenu items={items} position={menu.position} onClose={closeMenu} /> : null}
      <CommitActionDialogs
        dialog={dialog}
        onClose={closeDialog}
        onSubmitNewBranch={submitNewBranch}
        onSubmitNewTag={submitNewTag}
        onSubmitReset={submitReset}
      />
    </>
  );
}
