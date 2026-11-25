// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { SHORTCUT_ACTIONS } from '@/shared/utils/shortcutRegistry';

import { GLOBAL_ACTION_IDS } from '../useKeyboardShortcuts';

/**
 * 护栏：**面板级快捷键不得进全局白名单**（`GLOBAL_ACTION_IDS`）。
 *
 * Debug 动作的前提是「面板可见 + 有选中 session」，由 `runner/hooks/useDebugShortcuts`
 * 做面板级门控。若有人把它们加进全局白名单：
 * - **双触发** —— 全局一次 + 面板级一次，一次按键走两步；
 * - 面板不可见时也吃掉 F5 / F11 —— 那是 webview 的刷新 / 全屏，用户浏览文件时被无声劫持。
 *
 * 判据按 `category` 而非 id 前缀：新增面板级类别时自动覆盖，不用改测试。
 */
const PANEL_SCOPED_CATEGORIES = new Set(['debug']);

describe('全局快捷键白名单的范围', () => {
  it('面板级类别的动作不得出现在 GLOBAL_ACTION_IDS', () => {
    const offenders = SHORTCUT_ACTIONS.filter(
      (action) => PANEL_SCOPED_CATEGORIES.has(action.category) && GLOBAL_ACTION_IDS.has(action.id),
    ).map((action) => `${action.id} (${action.category})`);

    expect(offenders).toEqual([]);
  });

  it('全局动作都能在注册表里找到（无孤儿 id）', () => {
    const known = new Set(SHORTCUT_ACTIONS.map((a) => a.id));
    const orphans = [...GLOBAL_ACTION_IDS].filter((id) => !known.has(id));
    expect(orphans).toEqual([]);
  });
});
