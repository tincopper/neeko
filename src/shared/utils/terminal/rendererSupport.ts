import type { Terminal } from '@xterm/xterm';

/**
 * 渲染器恢复链打点名（红线 5：Event 名常量化，禁止双端/多处各自硬编码）。
 * 测试断言一律引用此处常量，禁止字面量重复。
 */
export const RENDERER_EVENT_RESUME = 'terminal.renderer.resume';
export const RENDERER_EVENT_RECOVERY = 'terminal.renderer.recovery';
export const RENDERER_EVENT_WEBGL_NULL = 'terminal.renderer.webgl-null';
export const RENDERER_EVENT_WEBGL = 'terminal.renderer.webgl';
export const RENDERER_EVENT_CANVAS = 'terminal.renderer.canvas';

type TerminalAddonCtor = new () => Parameters<Terminal['loadAddon']>[0];

export function toError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err));
}

export async function importCanvasAddonCtor(): Promise<TerminalAddonCtor> {
  try {
    const mod = await import('@xterm/addon-canvas');
    if (typeof mod.CanvasAddon !== 'function') {
      throw new Error("export 'CanvasAddon' missing from @xterm/addon-canvas");
    }
    return mod.CanvasAddon as unknown as TerminalAddonCtor;
  } catch (err) {
    throw withImportContext('@xterm/addon-canvas', err);
  }
}

export function isTerminalDisposed(term: Terminal): boolean {
  const core = (term as unknown as { _core?: { _store?: { isDisposed?: boolean } } })?._core;
  return !!core?._store?.isDisposed;
}

/** linkifier 存在性：CanvasAddon/WebglAddon.activate 会解引用 core.linkifier!，
 * dispose 竞态下它为 undefined，装载渲染层将抛
 * `undefined is not an object (this._linkifier2.onShowLinkUnderline)`。 */
export function hasLinkifier(term: Terminal): boolean {
  return !!(term as unknown as { _core?: { linkifier?: unknown } })._core?.linkifier;
}

/**
 * 动态 import 包装（字面量 specifier，Vite 可静态分析并重写到 optimizeDeps
 * 预打包产物）：失败时把模块名拼进错误消息。WebKit 的动态导入失败只有一句
 * "Importing a module script failed."（实测 2026-09-03），不指明是哪个模块
 * —— 没有模块名上下文，日志/通知对定位毫无帮助。
 */
export function withImportContext(specifier: string, err: unknown): Error {
  const detail = err instanceof Error ? err.message : String(err);
  return new Error(`dynamic import('${specifier}') failed: ${detail}`);
}
