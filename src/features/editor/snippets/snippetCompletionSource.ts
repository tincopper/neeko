/**
 * 本地补全源：用户自定义代码模块 + 语言内置模板（Go `TestXxx`）。
 *
 * 与 LSP `serverCompletionSource` 并列注册在 `autocompletion.override` 中；不依赖 LSP
 * 是否启动，因此无语言服务器的文件也能使用自定义代码模块。
 */
import {
  snippetCompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
  type CompletionSource,
} from '@codemirror/autocomplete';

import { languageForPath } from '@/shared/utils/languageRegistry';

import { getCodeSnippets } from '../api/codeSnippets';
import { documentFileName } from '../language/documentFile';

import { goTestSnippetOptions } from './languages/goTestSnippets';
import { normalizeSnippetTemplate } from './snippetSyntax';
import type { BuiltinSnippetProvider, SnippetProviderInput } from './types';

const BUILTIN_PROVIDERS: Readonly<Record<string, BuiltinSnippetProvider>> = {
  go: goTestSnippetOptions,
};

function userSnippetOptions(languageId: string | null): Completion[] {
  const snippets = getCodeSnippets();
  const options: Completion[] = [];
  for (const snippet of snippets) {
    if (snippet.enabled === false) continue;
    const languages = snippet.languages ?? [];
    if (languages.length > 0 && !languages.includes('*')) {
      if (!languageId || !languages.includes(languageId)) continue;
    }
    options.push(
      snippetCompletion(normalizeSnippetTemplate(snippet.body), {
        label: snippet.prefix,
        detail: snippet.description || snippet.name,
        type: 'snippet',
      }),
    );
  }
  return options;
}

export function createLocalCompletionSource(): CompletionSource {
  return (context: CompletionContext): CompletionResult | null => {
    const fileName = context.state.facet(documentFileName);
    const languageId = languageForPath(fileName);
    const wordMatch = context.matchBefore(/[\w-]+/);
    if (!wordMatch && !context.explicit) return null;

    const word = wordMatch?.text ?? '';
    const input: SnippetProviderInput = {
      state: context.state,
      fileName,
      languageId,
      word,
      explicit: context.explicit,
    };

    const options: Completion[] = [...userSnippetOptions(languageId)];
    const provider = languageId ? BUILTIN_PROVIDERS[languageId] : undefined;
    if (provider) options.push(...provider(input));
    if (options.length === 0) return null;

    const from = wordMatch?.from ?? context.pos;
    const to = wordMatch?.to ?? context.pos;
    return { from, to, options, validFor: /^[\w-]*$/ };
  };
}
