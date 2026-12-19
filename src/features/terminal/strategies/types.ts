import type { FitAddon } from '@xterm/addon-fit';
import type { Terminal } from '@xterm/xterm';

import type { TerminalInputController } from '@/shared/utils/terminalInput';

import type {
  TerminalWritePipeline,
  TerminalWritePipelineOptions,
} from '../components/terminalWritePipeline';

/**
 * 模拟器实例的两侧接线（输出：写流水线；输入：键盘 → PTY）。
 *
 * 与**会话**同寿、与具体的 xterm 实例无关：stall 自愈原地换模拟器时原样复用
 * （见 `components/terminalEmulator.ts` 的 `bindEmulator`）。
 */
export interface EmulatorBindings {
  outputFilter?: TerminalWritePipelineOptions['outputFilter'];
  onOutputActivity?: () => void;
  onDigested: () => void;
  onStalled: () => void;
  sendInput: (text: string) => void;
}

export interface CacheEntry {
  term: Terminal;
  fitAddon: FitAddon;
  element: HTMLElement;
  sessionId: string | null;
  unlisten: (() => void) | null;
  inputController: TerminalInputController | null;
  /**
   * 这个 entry **不拥有** 会话进程（接管了后端已建好的会话，如团队队长/成员 PTY）。
   *
   * 要区分所有权是因为「销毁缓存」与「杀掉进程」是两件事：关 tab / 自愈重建只该销毁缓存，
   * 而进程的生命周期归它的创建者（团队域 `TeamManager` 的关闭协议）。不区分的话，用户
   * 关掉队长终端 tab 就会 `kill` 掉整个团队的队长，而在界面上看不出是谁干的。
   */
  attached?: boolean;
  /**
   * 可见性控制面（`hide` / `show`）：挂到 entry 上供复用路径使用。只调拉取时延、不停止消费 ——
   * 隐藏终端必须继续无损消费，见 `TerminalViewBase` cleanup 处的不变式说明。
   */
  drainControl?: { hide: () => void; show: () => void } | null;
  /** T6：终端写入流水线（跨 tab 复用存活）。 */
  writePipeline?: TerminalWritePipeline | null;
  /** 模拟器的两侧接线（建会话时由 `bindEmulator` 写入；重建模拟器时复用）。 */
  bindings?: EmulatorBindings | null;
}

export interface TerminalStrategy {
  kind: 'local' | 'wsl' | 'remote';
  cacheKey: string;
  cache: Map<string, CacheEntry>;
  rebuildCallbacks: Map<string, () => void>;
  wrapperRefs: Map<string, HTMLDivElement>;
  createSession: (
    cols: number,
    rows: number,
    payload?: {
      command?: string;
      configId?: string;
      agentId?: string | null;
      resumeFrom?: string | null;
    },
  ) => Promise<string>;
  resize: (sessionId: string, cols: number, rows: number) => Promise<void>;
  closeSession: (sessionId: string) => Promise<void>;
  agentDelayMs: number;
  fontSize: number;
  fontFamily: string;
  gpuAccel: boolean;
  onSessionReady?: () => void;
  /** Optional output byte filter (Local removes 0x7f DEL) */
  outputFilter?: (bytes: Uint8Array) => Uint8Array | Uint8Array<ArrayBuffer>;
  /** Optional file links setup after terminal creation */
  setupFileLinks?: (term: Terminal) => void;
}
