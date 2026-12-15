import { panelView } from '@/shared/dock';

import type { ProjectUiContext } from './types';

/**
 * 「项目从未被打开过」的视图现场 —— R2「缺键 = 默认，不是继承」的**唯一**实现点。
 *
 * 左栏是项目列表的常驻位：给一个空白的收起态，用户第一眼看不到自己能做什么。
 * 右栏收起（它与底部槽一样是「按需打开」的工作面，不是常驻水位）。
 *
 * `right.activeView` 是 `null` 而不是具体视图：收起态的前台还没有被任何一次点击决定。
 * 渲染侧不会因此空白 —— `zoneFrontView` 对悬挂/null 的前台统一回落到槽内首个可渲染视图
 * （唯一实现点），所以「null 前台」与「写死 panelView('files')」等价，但前者不撒谎。
 */
export function emptyContext(): ProjectUiContext {
  return {
    zones: {
      left: { expanded: true, activeView: panelView('projects') },
      right: { expanded: false, activeView: null },
    },
    bottomPanel: null,
    bottomPanelLocked: false,
  };
}
