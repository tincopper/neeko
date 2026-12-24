/**
 * 「插入当前」仲裁 —— 把文本投给**当前激活的输入框**，而不是写死终端 / agent。
 *
 * 消费方：状态栏 Prompts 下拉与 Insert Prompt 对话框（经
 * `TerminalInsertApi.insertToCurrentInput` 注入，注册点在 `ProjectView`）；文件拖拽
 * （`useFileDrop.arbitrate()`）复用下方的激活段 `tryActivePorts`，但另有指针级与「非激活
 * 端口兜底」—— 两处的**整体**语义不同，不强行合并。
 *
 * 顺序（激活段 ③ 与 `useFileDrop.arbitrate` 的 ④⑤⑥ 共用 `tryActivePorts`，无指针级）：
 * ① 焦点所在已注册端口（composer / 代码编辑器 / 终端）—— 焦点是端口的键，不是元素类型；
 * ② 焦点所在普通文本控件（`<input>` / `<textarea>`，`execCommand('insertText')` 真落地才算）；
 * ③ 本 session 内 `isActive()` 为真的端口，按 agent-composer → code-editor → terminal 顺序；
 * ④ 都没有落地 → `false`（调用方降级 / 提示）。
 *
 * **选择器场景（`rememberInsertFocus`）**：状态栏下拉与 Insert Prompt 对话框打开后会占住焦点
 * （Radix 模态还会把焦点锁在对话框内），此刻 `document.activeElement` 是选择器自己的搜索框。
 * 因此选择器在投递前把「打开前聚焦的元素」登记进来：只认这个记住的元素（端口 / 文本控件），
 * 跳过 ①② 的实时焦点，再回落 ③ 激活端口。模块级单次消费，手法同 `useFileDrop.pendingDrag`。
 *
 * 每一级都**真的调 `insert()`**：能不能落地由端口返回值回答，`false` 继续下一级。
 * 只考虑本 session 的端口；后台 tab 的端口（`isActive() === false`）不参与。
 */

import {
  portsOf,
  resolvePortAtElement,
  resolvePortAtFocus,
  type InsertPort,
  type InsertPortKind,
} from './insertPorts';
import { focusedTextControl, insertIntoTextControl, isTextControl } from './textControlPort';

/** 激活端口的种类优先级：composer → 代码编辑器 → 终端（文件拖拽的激活段共用此序）。 */
export const ACTIVE_INPUT_KINDS: readonly InsertPortKind[] = [
  'agent-composer',
  'code-editor',
  'terminal',
];

/**
 * 按 [`ACTIVE_INPUT_KINDS`] 顺序试本 session 的**激活**端口（`isActive()` 为真），首个
 * `insert()` 落地的端口胜出；`onTry` 依次收到被试过的端口（诊断用）。
 *
 * 「插入当前」的 ③ 与文件拖拽的 ④⑤⑥ 共用本函数：种类顺序与「只认激活端口」是同一份契约，
 * 各写一遍必然分叉（表现：拖拽插进后台 composer，而按 Enter 插进当前输入框）。
 */
export function tryActivePorts(
  sessionKey: string,
  text: string,
  onTry?: (port: InsertPort) => void,
): InsertPort | null {
  for (const kind of ACTIVE_INPUT_KINDS) {
    for (const port of portsOf(sessionKey, kind)) {
      if (!port.isActive()) continue;
      onTry?.(port);
      if (port.insert(text)) return port;
    }
  }
  return null;
}

/** 选择器打开前聚焦的元素；`null` 也是有效登记（= 当时无焦点），靠 `hasPending` 区分。 */
let pendingFocus: Element | null = null;
let hasPendingFocus = false;

/**
 * 登记「打开选择器前聚焦的元素」，供下一次 `insertIntoActiveInput` 单次消费。
 *
 * 传 `null` 表示打开选择器时没有聚焦元素 —— 下一次插入会跳过实时焦点（避免把选择器自己的
 * 搜索框当目标），直接走激活端口。
 */
export function rememberInsertFocus(el: Element | null): void {
  pendingFocus = el;
  hasPendingFocus = true;
}

/** 放弃尚未消费的登记（选择器取消 / 变量表单取消时调用）。 */
export function clearRememberedInsertFocus(): void {
  pendingFocus = null;
  hasPendingFocus = false;
}

/** 把文本插进当前激活的输入框；`true` = 已落地，`false` = 没有任何输入面接住。 */
export function insertIntoActiveInput(sessionKey: string, text: string): boolean {
  const hasPreferred = hasPendingFocus;
  const preferred = pendingFocus;
  hasPendingFocus = false;
  pendingFocus = null;

  if (hasPreferred) {
    // 选择器占着焦点：只认打开前记住的元素（仍在文档里才可用），不读 document.activeElement。
    if (preferred?.isConnected) {
      const port = resolvePortAtElement(sessionKey, preferred);
      if (port?.insert(text)) return true;
      if (isTextControl(preferred) && insertIntoTextControl(preferred, text)) return true;
    }
  } else {
    // ① 焦点所在端口（正在打字的地方最优先）
    const atFocus = resolvePortAtFocus(sessionKey);
    if (atFocus?.insert(text)) return true;

    // ② 焦点普通文本控件（搜索框 / commit message 等，排除终端隐藏 textarea）
    const control = focusedTextControl();
    if (control?.insert(text)) return true;
  }

  // ③ 布局激活的输入端口（焦点不在任何输入面时，落到当前激活 tab 的输入框）
  return tryActivePorts(sessionKey, text) !== null;
}
