import type { KeyBinding } from '@codemirror/view';

import {
  applyPreferredFixAt,
  openQuickFixAt,
  runAiFixAt,
  viewProblemAt,
  type LspQuickFixContext,
} from './quickFixMenuActions';

/**
 * 编辑器内 quickfix 的键位层：`Alt-Enter` / `Mod-.` / `Mod-i` / `F2`
 * （见 `quickFixKeyBindings`）。
 */
export function quickFixKeyBindings(ctx: LspQuickFixContext): KeyBinding[] {
  return [
    // 与 tooltip 上的提示一一对应（VS Code 形态）
    { key: 'Alt-Enter', run: (view) => openQuickFixAt(view, ctx) },
    { key: 'Mod-.', run: (view) => applyPreferredFixAt(view, ctx) },
    // AI Fix（✨）：与 Mod-.（服务器首选）并存 —— B1：agent 自己改文件
    { key: 'Mod-i', run: (view) => runAiFixAt(view, ctx) },
    {
      key: 'F2',
      // 不依赖 view：只展开 Problems 面板
      run: () => {
        viewProblemAt(ctx);
        return true;
      },
    },
  ];
}
