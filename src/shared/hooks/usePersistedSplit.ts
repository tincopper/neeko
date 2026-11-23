import { useDefaultLayout } from 'react-resizable-panels';

/**
 * 可拖分栏的**尺寸持久化**（`useDefaultLayout` 在项目内的唯一入口）。
 *
 * # 为什么值得存在
 *
 * `useDefaultLayout` 有两个必须成对的知识点，写错时**没有任何报错**，只表现为
 * 「拖过的宽度读不回来」或「窗口 resize 之后默认宽度被覆盖」：
 *
 * 1. `onlySaveAfterUserInteractions: true` **不能省** —— 不传的默认是「每次布局提交
 *    都存」，含首次布局与窗口 resize；那样注释里「只存用户拖动」就是假话。
 * 2. 对「条件渲染面板」必须恒声明全部 `panelIds` —— 它按当前在场 id 集合分槽存布局，
 *    否则「打开第二块」那一步会把主面板宽度重置一次。
 *
 * 这两条原本以注释形式各写一遍（`WorkItemsSplitView` / `AppCenter`），而注释没有
 * 强制力。收敛到一个 hook 后，新增分栏只需给 id + panelIds。
 *
 * @param id 分栏组的存储键（Group 的 `id` 与 `useDefaultLayout` 的 `id` 必须同值）
 * @param panelIds 该组**可能**渲染的全部面板 id（含条件渲染的）
 */
export function usePersistedSplit(id: string, panelIds: string[]) {
  return useDefaultLayout({
    id,
    panelIds,
    onlySaveAfterUserInteractions: true,
  });
}
