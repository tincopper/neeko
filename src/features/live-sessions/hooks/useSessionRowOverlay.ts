import { useState } from 'react';

/**
 * 会话行 hover 覆盖槽的 UI 状态机：只有**菜单开合**能强制显示覆盖槽。
 *
 * 键盘聚焦的可见性由 `HoverActionSlot` 的 CSS `focus-within` 承担（不进 JS 状态机）：
 * 本地焦点态曾被 Radix 的「关闭回焦」点亮后卡死（WKWebView 下点击不 blur），
 * 行永久铺 `bg-bg-hover`、`⋯` 常显。父组件只消费派生的 `showActions`，不镜像后端资源状态。
 */
export function useSessionRowOverlay() {
  const [menuOpen, setMenuOpen] = useState(false);
  return { showActions: menuOpen, setMenuOpen };
}
