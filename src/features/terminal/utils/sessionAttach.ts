import { detachTerminalSession, repaintTerminalSession, resizeTerminal } from '../api/terminalApi';

/**
 * 「接回一条还活着的 PTY 会话」：成功返回会话 id，会话已经不在则返回 `null`。
 *
 * # 为什么用 `detach_terminal_session(id, false)` 当存活探针
 *
 * 后端那个命令做两件事：把 drain 的分离态关掉（恢复背压），并在 drain 不存在时返回
 * `false`。drain 的存活**就是** PTY 的存活（`close_and_notify` / `exit_and_notify` 都会摘掉
 * 它），所以不需要再加一条 `ping` 命令。
 *
 * # 为什么必须先关分离态
 *
 * 分离态（后台运行）的 drain 只保留尾部、从不背压。不关掉它，接回来之后生产者仍会丢字节。
 *
 * # 为什么接回时必须逼 TUI 整屏重绘
 *
 * 新建的 xterm 从输出流的**中段**开始解析（尾部之前的数据已经不在了），而 TUI 只做差量重绘
 * —— 屏幕与它的模型错位：内容重叠、局部不更新。与 TUI 无关的「请整屏重画」信号只有
 * SIGWINCH，而内核只在尺寸真的变化时才投递它，所以后端做一次 knock（真实尺寸 → 多一行 →
 * 还原）。knock 的第一跳就是真实尺寸，顺带补上了「分离期间窗口被缩放」的尺寸同步。
 */
export async function attachLiveSession(
  sessionId: string,
  cols: number,
  rows: number,
): Promise<string | null> {
  const alive = await detachTerminalSession(sessionId, false).catch(() => false);
  if (!alive) return null;
  await repaintLiveSession(sessionId, cols, rows);
  return sessionId;
}

/**
 * 让会话里的 TUI 按给定网格整屏重绘 —— 任何「换了一个新模拟器去接一条在跑的 PTY」的路径
 * 都要调（接回后台会话、stall 自愈重建模拟器）：新模拟器与 TUI 的屏幕模型对不上，只有整屏
 * 重画能让两边重新一致。
 *
 * 尽力而为：会话刚好结束、IPC 失败都不影响调用方（最坏情况是屏幕要等 TUI 自己下一次重画）。
 * `VITE_TERMINAL_REPAINT_KNOCK=0` 退回普通 resize（knock 会让 TUI 按临时尺寸闪一帧，
 * 实机验证期用来对比）。
 */
export async function repaintLiveSession(
  sessionId: string,
  cols: number,
  rows: number,
): Promise<void> {
  const repaint = import.meta.env.VITE_TERMINAL_REPAINT_KNOCK !== '0';
  await (
    repaint ? repaintTerminalSession(sessionId, cols, rows) : resizeTerminal(sessionId, cols, rows)
  ).catch(() => undefined);
}
