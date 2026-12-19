/**
 * 把配置里的补全运行时开关同步到模块级缓存（CM6 回调只能同步读取）。
 *
 * 写入方唯一：`useAppConfigOwner` 在加载 / 保存后调用；集中一处避免 owner 因多个
 * 缓存写入而膨胀。
 */
import { setCodeSnippets } from '@/features/editor/api/codeSnippets';
import { setLspImportStrategy } from '@/features/lsp/api/lspImportStrategy';

import type { AppConfig } from '../types';

export function syncCompletionRuntimeConfig(config: Pick<AppConfig, 'lsp' | 'codeSnippets'>): void {
  setLspImportStrategy(config.lsp.importStrategy);
  setCodeSnippets(config.codeSnippets ?? []);
}
