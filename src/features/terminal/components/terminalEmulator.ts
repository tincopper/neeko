/**
 * xterm 模拟器：构造、接线、原地重建。
 *
 * 从 `TerminalViewBase` 的创建分支抽出，因为同一套动作有两个调用方：
 * - 首次创建（挂进宿主 → open → fit 出网格 → 建会话）；
 * - stall 自愈（[ `rebuildTerminalEmulator` ]）：**只换模拟器，PTY 会话不动**。
 *
 * 为什么自愈不该动会话：写流水线卡死说明坏的是渲染这一侧（xterm / WebView），不是进程。
 * 关掉 PTY 再建一条新会话对跑着任务的 agent 是毁灭性的 —— 屏幕坏了，不该让 agent 陪葬。
 */
import { FitAddon } from '@xterm/addon-fit';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { Terminal } from '@xterm/xterm';

import {
  applyRenderer,
  buildTerminalOptions,
  hideWebglRenderer,
  safeDisposeTerminal,
} from '@/shared/utils/terminal';
import { setupTerminalInput } from '@/shared/utils/terminalInput';
import { buildMonoStack, ensureTerminalFontsReady } from '@/shared/utils/typography';

import type { CacheEntry, EmulatorBindings } from '../strategies/types';
import { repaintLiveSession } from '../utils/sessionAttach';

import { createTerminalWritePipeline } from './terminalWritePipeline';

/** 一个建好的模拟器：终端实例、fit 插件、它在文档里的宿主元素。 */
export interface TerminalEmulator {
  term: Terminal;
  fitAddon: FitAddon;
  element: HTMLDivElement;
}

export interface TerminalEmulatorOptions {
  fontSize: number;
  fontFamily: string;
  gpuAccel: boolean;
  /** 文件链接（创建后装到终端上）。 */
  setupFileLinks?: (term: Terminal) => void;
  /** 宿主容器：给了就先挂进去再 `open` —— 首次创建必须这样，网格要靠 fit 测出来。 */
  host?: HTMLElement;
  /**
   * 初始网格。不给就用 xterm 默认值，由随后的 fit 决定（只适用于「马上挂进文档」）；
   * 不在文档里的模拟器必须显式给 —— 没有可测量的尺寸。
   */
  cols?: number;
  rows?: number;
  /** 字体门闩之后「还该不该建」：调用方在这期间可能已经卸载 / 切走。 */
  shouldAbort?: () => boolean;
}

/**
 * 建模拟器：字体门闩 → Terminal + addon → 挂宿主 → open → 渲染器 → 文件链接。
 *
 * P0-A 字体门闩（根治字体加载竞态，见 shared/utils/typography）：打包 mono 字体就绪前
 * open() 会令 xterm 按 fallback 字形测量，且 WebGL 图集首帧把 fallback 字形锁死进纹理
 * 缓存 —— 表现即「开 GPU 后 TUI 渲染不精细/乱码」。门闩通过才 open，首帧即真实字形。
 *
 * 渲染器：确定性 RendererPlan 选型（启动期探测 + 预热，见 shared/utils/terminal）。
 * GPU 配置开启且 webgl 可用 → WebGL，否则 Canvas（xterm 6 默认 DOM renderer 在 TUI 高频
 * 重绘下内存爆炸）。
 *
 * 返回 `null` = 门闩期间调用方已放弃（`shouldAbort`），什么都没建。
 */
export async function createTerminalEmulator(
  options: TerminalEmulatorOptions,
): Promise<TerminalEmulator | null> {
  const { fontSize, fontFamily, gpuAccel, setupFileLinks, host, cols, rows, shouldAbort } = options;
  await ensureTerminalFontsReady(buildMonoStack(fontFamily), fontSize);
  if (shouldAbort?.()) return null;

  const element = document.createElement('div');
  element.style.width = '100%';
  element.style.height = '100%';

  const hasGrid = cols !== undefined && rows !== undefined;
  const term = new Terminal({
    ...buildTerminalOptions({ terminalFontSize: fontSize, monoFontFamily: fontFamily }),
    ...(hasGrid ? { cols, rows } : {}),
  });
  const fitAddon = new FitAddon();
  term.loadAddon(fitAddon);
  const unicode11 = new Unicode11Addon();
  term.loadAddon(unicode11);
  term.unicode.activeVersion = '11';

  host?.appendChild(element);
  term.open(element);
  void applyRenderer(term, gpuAccel);
  setupFileLinks?.(term);
  return { term, fitAddon, element };
}

/**
 * 把 `entry.term` 接到输出与输入两条链上，并把接线记在条目上。
 *
 * 接线与会话同寿、与模拟器实例无关：重建模拟器时原样复用，不需要调用方再提供一遍。
 * drain 调度器的 `write` / `pendingWrites` 都经 `entry.writePipeline` 间接读 —— 这里换掉
 * 流水线，调度器无感。
 */
export function bindEmulator(entry: CacheEntry, bindings: EmulatorBindings): void {
  const { outputFilter, onOutputActivity, onDigested, onStalled, sendInput } = bindings;
  entry.bindings = bindings;
  entry.writePipeline = createTerminalWritePipeline({
    term: entry.term,
    outputFilter,
    onOutputActivity,
    onDigested,
    onStalled,
  });
  entry.inputController = setupTerminalInput({ term: entry.term, sendInput });
}

export type TerminalEmulatorRebuildOptions = Pick<
  TerminalEmulatorOptions,
  'fontSize' | 'fontFamily' | 'gpuAccel' | 'setupFileLinks'
>;

/**
 * 原地重建模拟器（stall 自愈）：换掉 `term` / `fitAddon` / `element` 与它们的接线，
 * **会话身份不动** —— `sessionId`、所有权（`attached`）、drain 控制面、事件监听全部保留，
 * 进程继续跑。
 *
 * 新模拟器沿用旧网格：重建可能发生在 tab 隐藏时（没有可 fit 的容器），网格不对的话随后
 * 的整屏重绘会被解析错位。换完请 TUI 按该网格整屏重绘（[ `repaintLiveSession` ]）——
 * 新屏幕从空白开始，只有整屏重画之后才与 TUI 的模型一致。
 *
 * `isCurrent`：建新模拟器要过字体门闩（一个 await），期间条目可能已被销毁或被新条目取代
 * —— 那就丢弃新模拟器，原条目一个字段都不动。返回是否完成了重建。
 */
export async function rebuildTerminalEmulator(
  entry: CacheEntry,
  isCurrent: () => boolean,
  options: TerminalEmulatorRebuildOptions,
  /** 视图仍挂在这个条目上时重挂到新模拟器（否则它还指着已销毁的旧终端）。 */
  onSwapped?: () => void,
): Promise<boolean> {
  const bindings = entry.bindings;
  if (!bindings || !entry.sessionId) return false;
  const { cols, rows } = entry.term;
  const sessionId = entry.sessionId;

  const next = await createTerminalEmulator({ ...options, cols, rows });
  if (!next) return false;
  if (!isCurrent()) {
    safeDisposeTerminal(next.term);
    return false;
  }

  entry.inputController?.dispose();
  entry.writePipeline?.dispose();
  safeDisposeTerminal(entry.term);
  entry.term = next.term;
  entry.fitAddon = next.fitAddon;
  entry.element = next.element;
  bindEmulator(entry, bindings);
  // 新模拟器先按「隐藏」处理（GL 进暖集、受容量约束）：重建多半发生在 tab 切走之后，没有视图
  // 会替它做这一步。视图还挂着的话，随后的重挂会经 cleanup → attach 再 hide → show 一遍。
  hideWebglRenderer(next.term);
  onSwapped?.();
  await repaintLiveSession(sessionId, cols, rows);
  return true;
}
