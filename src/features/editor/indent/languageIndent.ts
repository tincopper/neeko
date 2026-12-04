import { languageForPath } from '@/shared/utils/languageRegistry';

import { detectIndent, type IndentUnit } from './detectIndent';

/**
 * 语言惯例缩进（C3 兜底）：文件里检测不出缩进风格时使用。
 *
 * 数据驱动的开闭：新增语言 = 加一行，不改判定逻辑。语言 id 取
 * `languageForPath`（扩展名 / 文件名 → 规范语言 id 的唯一事实源），不在这里再造
 * 扩展名映射。
 */
const TAB_LANGUAGES: ReadonlySet<string> = new Set(['go', 'makefile']);

const FOUR_SPACE_LANGUAGES: ReadonlySet<string> = new Set([
  'java',
  'kotlin',
  'rust',
  'python',
  'c',
  'cpp',
  'csharp',
  'swift',
  'php',
  'scala',
]);

const DEFAULT_INDENT: IndentUnit = { kind: 'space', width: 2 };

export function fallbackIndentOf(filePath: string): IndentUnit {
  const language = languageForPath(filePath);
  if (language && TAB_LANGUAGES.has(language)) return { kind: 'tab' };
  if (language && FOUR_SPACE_LANGUAGES.has(language)) return { kind: 'space', width: 4 };
  return DEFAULT_INDENT;
}

/**
 * 文件的缩进单位：检测优先，检测不出用语言兜底（决策：检测 + 兜底，不做 .editorconfig）。
 */
export function indentUnitOf(filePath: string, text: string): IndentUnit {
  return detectIndent(text) ?? fallbackIndentOf(filePath);
}
