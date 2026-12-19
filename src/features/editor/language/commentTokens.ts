/**
 * 文件路径 → 注释标记（编辑器自动补全用的语言数据）。
 *
 * 核心语言复用 `commentSyntax` 的单一数据表；该表只建模注释翻译支持的语言家族，
 * 其余有注释语法的语言在此补充数据行，通用 Enter 逻辑不做语言分支（红线 15）。
 */
import { languageForPath } from '@/shared/utils/languageRegistry';

import { detectFamily, syntaxFor } from './commentSyntax';

export interface CommentTokens {
  /** 行注释标记，按长度降序（`///` 先于 `//`）。 */
  lineMarkers: readonly string[];
  blockOpen: string | null;
  blockClose: string | null;
}

const HASH_COMMENTS: CommentTokens = { lineMarkers: ['#'], blockOpen: null, blockClose: null };
const C_STYLE_COMMENTS: CommentTokens = {
  lineMarkers: ['//'],
  blockOpen: '/*',
  blockClose: '*/',
};

const EXTRA_BY_LANGUAGE_ID: Readonly<Record<string, CommentTokens>> = {
  c: C_STYLE_COMMENTS,
  cpp: C_STYLE_COMMENTS,
  csharp: C_STYLE_COMMENTS,
  kotlin: C_STYLE_COMMENTS,
  swift: C_STYLE_COMMENTS,
  scala: C_STYLE_COMMENTS,
  php: C_STYLE_COMMENTS,
  protobuf: C_STYLE_COMMENTS,
  sql: { lineMarkers: ['--'], blockOpen: '/*', blockClose: '*/' },
  ruby: HASH_COMMENTS,
  perl: HASH_COMMENTS,
  powershell: HASH_COMMENTS,
  properties: HASH_COMMENTS,
  dockerfile: HASH_COMMENTS,
  toml: HASH_COMMENTS,
  yaml: HASH_COMMENTS,
  shell: HASH_COMMENTS,
  lua: { lineMarkers: ['--'], blockOpen: '--[[', blockClose: ']]' },
};

export function commentTokensForFile(fileName: string): CommentTokens | null {
  const family = detectFamily(fileName);
  if (family !== 'unknown' && family !== 'stream') {
    const syntax = syntaxFor(family);
    return {
      lineMarkers: syntax.lineMarkers,
      blockOpen: syntax.blockOpen,
      blockClose: syntax.blockClose,
    };
  }
  const languageId = languageForPath(fileName);
  return languageId ? (EXTRA_BY_LANGUAGE_ID[languageId] ?? null) : null;
}
