import { panelView } from '@/shared/dock';

/**
 * 派生指定项目的浏览器 webview label。
 * 与后端约定格式一致。
 */
export const getProjectBrowserLabel = (projectId: string): string => `neeko-browser-${projectId}`;

/**
 * 派生编辑器 Browser tab 的 webview label（每 tab 独立 webview）。
 * 与后端约定格式一致：tabId 作为唯一键，事件路由按此 label 过滤。
 */
export const getBrowserTabLabel = (tabId: string): string => `neeko-browser-tab-${tabId}`;

/**
 * 浏览器面板的视图身份（`DOCK_VIEW_META` 的浏览器行）。
 *
 * 唯一消费者是 `useBrowserPanelSession` 的可见性判据（本项目 zone 前台是不是它）。
 * 放在这里是因为它与上面两个 label 属同一族事实：**浏览器面板的身份字符串**。
 * （切换项目时的 dock 决策模块已随「zone 前台按项目记忆」删除 —— 那份决策的存在
 * 前提是「右槽前台全局唯一」，分槽后不成立。）
 */
export const BROWSER_VIEW = panelView('browser');
