export {
  TERMINAL_FONT_SIZE_FALLBACK,
  TERMINAL_SCROLLBACK,
  buildTerminalOptions,
  resolveTerminalFontFamily,
  resolveTerminalFontSizeFromConfig,
  resolveTerminalType,
} from './terminal/options';
export type { BuildTerminalOptionsParams, TerminalTypeOptions } from './terminal/options';

export { buildTerminalTheme } from './terminal/theme';

export {
  RENDERER_EVENT_CANVAS,
  RENDERER_EVENT_RECOVERY,
  RENDERER_EVENT_RESUME,
  RENDERER_EVENT_WEBGL,
  RENDERER_EVENT_WEBGL_NULL,
  isTerminalDisposed,
} from './terminal/rendererSupport';

export {
  applyRenderer,
  detectActiveRenderer,
  detectWebgl,
  preloadRendererAddons,
  resolveRendererPlan,
} from './terminal/renderer';

export {
  healWebglRenderer,
  hideWebglRenderer,
  loadWebglRenderer,
  resumeWebglRenderer,
  safeDisposeTerminal,
  showWebglRenderer,
  suspendWebglRenderer,
} from './terminal/webglLifecycle';

export type { RendererPlan, WebglAddonLike, WebglRecoveryHandler } from './terminal/webglState';

// 字体栈唯一真相已收敛至 shared/utils/typography.ts（SSOT）。
// 此处保留兼容 re-export，避免既有调用方与单测的导入路径断裂。
export {
  MONO_DEFAULT as DEFAULT_FONT_FAMILY,
  buildMonoStack as buildFontFamily,
} from './typography';
