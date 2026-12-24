import { useEditorStore } from '@/shared/store/editorStore';
import { selectCurrentTabId } from '@/shared/store/editorTabSelectors';

/**
 * 插入端口 `isActive()` 的唯一写法 —— 三个注册方（代码编辑器 / composer / 终端）共用。
 *
 * 判据是 `editorTabSelectors.selectCurrentTabId`（「当前 tab」= `lastTabActivation` 指向且仍存活
 * 的 tab，覆盖中心 / dock / pinned；无则回落中心激活组前台），**不是** `selectActiveTabId`：
 * 只看中心激活组会把默认停靠右栏的 agent-chat / 终端误判成非激活，表现为「明明在用它，却提示
 * 没有可插入的输入框」。判据一旦在某个注册方里分叉，仲裁就会把后台 tab 当成激活输入。
 */
export function createCurrentTabIsActive(tabKey: string, tabId: string): () => boolean {
  return () => selectCurrentTabId(useEditorStore.getState(), tabKey) === tabId;
}
