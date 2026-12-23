/**
 * 注释翻译的跨层共享类型与默认值。
 *
 * 类型 / 常量只在这里定义一份，避免引擎、控制器、渲染层与 hook 各自重复字面量联合。
 */
import type { CommentDisplayMode } from '@/shared/types/settings';

/** 失败类型：决定 UI 的措辞与是否可单组重试。 */
export type FailureKind = 'validation' | 'transport';

/** 1-based 行范围（含端点）。 */
export interface LineRange {
  startLine: number;
  endLine: number;
}

/** 一次翻译的运行范围 / 缓存模式选项。 */
export interface TranslationScopeOptions {
  /** 只处理这些组（`CommentGroup.startLine`，1-based）。 */
  onlyGroups?: readonly number[];
  /** 只处理与该行范围相交的注释组。 */
  rangeLines?: LineRange;
  /** 只读缓存、不调用模型（恢复路径）。 */
  cacheOnly?: boolean;
}

/** 默认译文显示模式（`below`：注释下方追加译文块）。 */
export const DEFAULT_COMMENT_MODE: CommentDisplayMode = 'below';

/** 默认目标语言（与 Settings › Editor 的缺省值一致）。 */
export const DEFAULT_COMMENT_TARGET_LANGUAGE = '简体中文';
