import { useCallback, useRef } from 'react';

import { rememberInsertFocus } from './activeInput';

/**
 * 「打开选择器前聚焦的元素」的捕获与交还 —— 状态栏 Prompts 下拉与 Insert Prompt 对话框共用。
 *
 * # 为什么需要
 *
 * 选择器打开后会占住焦点（Radix 模态还把焦点锁在对话框内），投递瞬间的
 * `document.activeElement` 是**选择器自己的搜索框**，不是用户真正在用的输入面。因此必须在
 * 打开之前记住它，投递时交还给仲裁（`activeInput.ts::rememberInsertFocus`）。
 *
 * 捕获时机由调用方决定，两处都**不能**放进随数据重跑的 effect：
 * - 状态栏 chip 在 `mousedown`：Chromium 的默认行为会把焦点移到按钮上；
 * - Insert Prompt 对话框在 `open` 翻转的独立 effect：`prompts` 加载完成会重跑那个 effect。
 */

/** 打开选择器时焦点所在的元素；`document.body` 不算焦点（它是所有端口的祖先）。 */
function currentFocusElement(): HTMLElement | null {
  const active = document.activeElement;
  return active instanceof HTMLElement && active !== document.body ? active : null;
}

export interface InsertOpenerFocus {
  /** 打开选择器前调用：登记当时的焦点元素（下一次投递的依据）。 */
  rememberOpener: () => void;
  /**
   * 取出并清空登记（单次消费）；`null` = 打开时没有可用焦点元素。
   *
   * 选择器**未投递就关闭**（Esc / 点外部）时也必须调用它丢弃登记，否则下一次键盘打开会消费到
   * 上一次留下的过期元素。
   */
  consumeOpener: () => HTMLElement | null;
}

export function useInsertOpenerFocus(): InsertOpenerFocus {
  const openerRef = useRef<HTMLElement | null>(null);

  const rememberOpener = useCallback(() => {
    openerRef.current = currentFocusElement();
  }, []);

  const consumeOpener = useCallback(() => {
    const opener = openerRef.current;
    openerRef.current = null;
    return opener;
  }, []);

  return { rememberOpener, consumeOpener };
}

/**
 * 投递前把「打开选择器前聚焦的元素」交还焦点，并登记给仲裁。
 *
 * `onMissing` 在没有可恢复元素时执行（例如 blur 掉选择器自己的搜索框）。
 *
 * **登记是必须的，哪怕元素是 `null`**：不登记时仲裁会去读实时焦点，把选择器自己的搜索框当成
 * 目标输入框（文本落进搜索框、用户以为插到了别处）。
 */
export function handBackInsertFocus(opener: HTMLElement | null, onMissing?: () => void): void {
  const connected = opener?.isConnected ? opener : null;
  if (connected) connected.focus();
  else onMissing?.();
  rememberInsertFocus(connected);
}
