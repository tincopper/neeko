/**
 * xterm 终端适配器：把 `parseConsoleLinks` + `ConsoleLinkSession` 装到 xterm 上。
 *
 * - 下划线反馈：`ILinkProvider.provideLinks` 只返回 `session.resolve` 成功的 span；
 * - 真实激活：沿用既有手动 mousedown 几何映射（不依赖 xterm 内部 link 激活，read-only
 *   终端下不可靠）；`Cmd/Ctrl + 点击` 调 `activate`，普通点击按 `plainClickReveal`
 *   调 `reveal`（Task Console 既有行为）或保持不动作（保留文本选择）。
 */
import type { ILink, Terminal } from '@xterm/xterm';

import { parseConsoleLinks } from './parse';
import type { ConsoleLinkSession, ConsoleLinkSpan } from './types';

export interface XtermConsoleLinkOptions {
  /** 普通点击在文件管理器中 reveal（Task Console 保留既有行为）；默认 false。 */
  plainClickReveal?: boolean;
}

function findSpanAtColumn(lineText: string, column: number): ConsoleLinkSpan | null {
  const index = column - 1;
  for (const span of parseConsoleLinks(lineText)) {
    if (index >= span.start && index < span.end) return span;
  }
  return null;
}

export function installXtermConsoleLinks(
  term: Terminal,
  session: ConsoleLinkSession,
  options: XtermConsoleLinkOptions = {},
): () => void {
  const container = term.element;
  if (!container) return () => {};

  let disposed = false;

  // 下划线视觉反馈（文件路径）。
  let providerDisposable: { dispose(): void } | undefined;
  try {
    providerDisposable = term.registerLinkProvider({
      provideLinks(bufferLineNumber, callback) {
        if (disposed) {
          callback(undefined);
          return;
        }
        const bufferLine = term.buffer.active.getLine(bufferLineNumber - 1);
        const lineText = bufferLine?.translateToString();
        if (!lineText) {
          callback(undefined);
          return;
        }
        const spans = parseConsoleLinks(lineText);
        if (spans.length === 0) {
          callback(undefined);
          return;
        }
        void Promise.all(
          spans.map(async (span) => ({ span, resolved: await session.resolve(span) })),
        ).then((entries) => {
          if (disposed) {
            callback(undefined);
            return;
          }
          const links: ILink[] = [];
          for (const { span, resolved } of entries) {
            if (!resolved) continue;
            links.push({
              range: {
                start: { x: span.start + 1, y: bufferLineNumber },
                end: { x: span.end + 1, y: bufferLineNumber },
              },
              text: span.text,
              // 真实激活由下方 mousedown 处理，避免依赖 xterm 内部 link 激活。
              activate: () => {},
            });
          }
          callback(links.length > 0 ? links : undefined);
        });
      },
    });
  } catch {
    // registerLinkProvider 需要 allowProposedApi（终端构造已开启）；失败不阻塞点击跳转。
  }

  const positionFromEvent = (event: MouseEvent): { line: number; column: number } | null => {
    const rowsEl = container.querySelector('.xterm-rows') as HTMLElement | null;
    if (!rowsEl) return null;
    const rect = rowsEl.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;

    const cellWidth = rect.width / term.cols;
    const cellHeight = rect.height / term.rows;
    if (cellWidth <= 0 || cellHeight <= 0) return null;

    const column = Math.floor((event.clientX - rect.left) / cellWidth) + 1;
    const visibleRow = Math.floor((event.clientY - rect.top) / cellHeight);
    const line = term.buffer.active.viewportY + visibleRow;
    return { line, column };
  };

  const handleMouseDown = (event: MouseEvent) => {
    if (event.button !== 0) return;
    const pos = positionFromEvent(event);
    if (!pos) return;
    const bufferLine = term.buffer.active.getLine(pos.line);
    const lineText = bufferLine?.translateToString();
    if (!lineText) return;

    const span = findSpanAtColumn(lineText, pos.column);
    if (!span) return;

    event.preventDefault();
    event.stopPropagation();

    void session
      .resolve(span)
      .then((resolved) => {
        if (!resolved) return;
        if (event.metaKey || event.ctrlKey) {
          void session.activate(resolved).catch((error) => {
            console.error('[console-links] failed to open link:', error);
          });
          return;
        }
        if (options.plainClickReveal) session.reveal?.(resolved);
      })
      .catch((error) => {
        console.error('[console-links] resolve failed:', error);
      });
  };

  container.addEventListener('mousedown', handleMouseDown);

  return () => {
    disposed = true;
    container.removeEventListener('mousedown', handleMouseDown);
    providerDisposable?.dispose();
  };
}
