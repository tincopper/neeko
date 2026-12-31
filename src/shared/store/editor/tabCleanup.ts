import type { EditorSplitLayout, Tab } from '@/shared/types';
import type { TabKind } from '@/shared/types/tab';

import type { TabCleanupContext, TabCleanupFn, TabCleanupSurface } from './types';

/**
 * Tab 关闭清理注册表（feature 解耦的按 kind 分发）。
 *
 * 各 feature 通过 `registerTabCleanup(kind, fn)` 注册其 tab 的销毁清理
 * （如 terminal 的 PTY cache 回收、browser 的 webview destroy + 状态移除）。
 * `closeTab` / `clearProjectTabs` 在移除 tab 后调用对应 handler。
 * 以此避免 feature 间（terminal ↔ browser）互相导入造成的循环依赖。
 */
const tabCleanupRegistry = new Map<TabKind, TabCleanupFn>();

export function registerTabCleanup(kind: TabKind, fn: TabCleanupFn): void {
  tabCleanupRegistry.set(kind, fn);
}

export function unregisterTabCleanup(kind: TabKind): void {
  tabCleanupRegistry.delete(kind);
}

export function runTabCleanup(tabKey: string, tab: Tab, context: TabCleanupContext): void {
  try {
    tabCleanupRegistry.get(tab.data.kind)?.(tabKey, tab, context);
  } catch (err) {
    // 清理 handler 异常不得外溢：到此处 store 的移除变更已提交，异常不再有恢复
    // 意义，只会破坏调用方后续流程（closeTab 的事件流 / clearProjectTabs 的多键
    // 空间循环、移除项目后的 store 兜底）。注册表是对 feature 开放的扩展点，故障
    // 隔离属于分发点职责。
    console.error(`[editorStore] tab cleanup failed (kind=${tab.data.kind}, tabId=${tab.id})`, err);
  }
}

/** 布局里一条 tab 的 surface；布局缺失（未建布局的旧快照）按中心区处理。 */
export function cleanupSurfaceOf(
  layout: EditorSplitLayout | undefined,
  tabId: string,
): TabCleanupSurface {
  if (!layout) return 'center';
  if (layout.pinnedTabIds.includes(tabId)) return 'pinned';
  if (layout.docked.left.tabIds.includes(tabId)) return 'docked-left';
  if (layout.docked.right.tabIds.includes(tabId)) return 'docked-right';
  return 'center';
}
