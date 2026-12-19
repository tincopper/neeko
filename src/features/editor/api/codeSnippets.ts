/**
 * 用户自定义代码模块的运行时同步缓存（补全源在 CM6 回调里只能同步读取）。
 *
 * 唯一写点是 `useAppConfigOwner`（加载 / 保存配置时同步）；默认空数组。
 */
import type { CodeSnippet } from '@/shared/types/settings';

let currentSnippets: readonly CodeSnippet[] = [];

export function getCodeSnippets(): readonly CodeSnippet[] {
  return currentSnippets;
}

export function setCodeSnippets(snippets: readonly CodeSnippet[]): void {
  currentSnippets = snippets;
}
