import type { StateCreator } from 'zustand';

import { contextOf, withContext } from './shared';
import type { BottomSlice, UiStateStore } from './types';

/**
 * 底部固定面板 slice —— `byProject[*].bottomPanel` / `bottomPanelLocked` 的**唯一**写入口。
 *
 * ## 为什么这里保留显式 `projectId`（与 zoneSlice 相反）
 *
 * `taskStore` 的会话属于各自项目：后台项目跑完的 git / task 会话必须能写**它自己**的槽，
 * 而不是「当前 UI 的项目」。把项目身份收进 store 内部解析会让这类调用被迫先切项目 ——
 * 那是把数据流问题变成时序问题。所以四个 action 都显式收 `projectId`（design §5）。
 *
 * ## 否决位（intent precedence）的语义分界
 *
 * - `openPanel`（ensure）= 系统在**回放/同步已经存在的数据**（DAP 输出、既有会话）；
 *   用户否决过就必须让步 → `locked` 时 entirely no-op。
 * - `beginFlow`（新起点）= 用户刚发起一件会产生输出的事（Run / Debug 启动 / View Problem /
 *   打开 console）→ 解除否决并打开。
 * - `togglePanel` / `closePanel` = 用户**显式**动作，永远生效并写否决位。
 *
 * 把 `openPanel` 用于新起点，或把 `beginFlow` 用于回放，都会让「关掉的面板自己回来」
 * 与「重跑看不到输出」二者之一重现。
 */
export const createBottomSlice: StateCreator<UiStateStore, [], [], BottomSlice> = (set) => ({
  openPanel: (projectId, id) =>
    set((state) => {
      const context = contextOf(state, projectId);
      // 用户否决优先于系统数据流：这就是「关掉的面板不自己回来」的全部机制。
      if (context.bottomPanelLocked) return state;
      if (context.bottomPanel === id) return state;
      return withContext(state, projectId, { ...context, bottomPanel: id });
    }),

  closePanel: (projectId, id) =>
    set((state) => {
      const context = contextOf(state, projectId);
      // id 守卫不可省：否则「先开 A 再关 B」会误清 A（补偿式互斥的经典翻车）。
      if (context.bottomPanel !== id) return state;
      return withContext(state, projectId, {
        ...context,
        bottomPanel: null,
        bottomPanelLocked: true,
      });
    }),

  togglePanel: (projectId, id) =>
    set((state) => {
      const context = contextOf(state, projectId);
      const closing = context.bottomPanel === id;
      return withContext(state, projectId, {
        ...context,
        bottomPanel: closing ? null : id,
        // 用户关掉 = 否决（命令式流程不得再打开）；用户打开 = 明确要看，解除否决。
        bottomPanelLocked: closing,
      });
    }),

  beginFlow: (projectId, id) =>
    set((state) => {
      const context = contextOf(state, projectId);
      // id 守卫：槽位正被**另一个**面板占着时，`locked` 记录的是「用户否决了那个面板」，
      // 本次 beginFlow 只接管槽位、不代它解除否决位（避免 beginFlow(problems) 顺手解锁
      // debug 的否决）。槽位空着（用户关掉的正是这一族）或就是 id 自己在占 ⇒ 本次请求
      // 本身就是「我要看」，清掉否决位。
      const ownedByOther = context.bottomPanel !== null && context.bottomPanel !== id;
      return withContext(state, projectId, {
        ...context,
        bottomPanel: id,
        bottomPanelLocked: ownedByOther ? context.bottomPanelLocked : false,
      });
    }),
});
