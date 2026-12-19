/**
 * Go 测试函数模板补全（`TestXxx`）。
 *
 * 仅在 `_test.go` 中、输入词以 `Test` 开头（或显式触发）时生效：
 * - 始终提供表格驱动的 `TestXxx` 模板；
 * - 用 Lezer AST 收集当前文件顶层可测函数（含小写函数，首字母大写生成 `TestCreate`），
 *   生成带参数/返回断言的 `Test<Func>` 模板；
 * - 不匹配字符串/注释中的伪声明（AST 保证），排除测试/基准/入口函数。
 */
import { snippetCompletion, type Completion } from '@codemirror/autocomplete';

import { baseNameOf } from '@/shared/utils/languageRegistry';

import type { SnippetProviderInput } from '../types';

import {
  buildGenericGoTestSnippet,
  buildGoTestSnippet,
  collectGoTestTargets,
  goTestNameForFunction,
} from './goTestTemplate';

function isGoTestFile(fileName: string): boolean {
  return baseNameOf(fileName).toLowerCase().endsWith('_test.go');
}

export function goTestSnippetOptions(input: SnippetProviderInput): Completion[] {
  const { fileName, word, explicit, state } = input;
  if (!isGoTestFile(fileName)) return [];
  if (!word.startsWith('Test') && !(explicit && word === '')) return [];

  const options: Completion[] = [];
  const seen = new Set<string>();
  const push = (option: Completion): void => {
    const label = option.label;
    if (seen.has(label)) return;
    seen.add(label);
    options.push(option);
  };

  for (const target of collectGoTestTargets(state)) {
    const testName = goTestNameForFunction(target.name);
    push(
      snippetCompletion(buildGoTestSnippet(target), {
        label: testName,
        detail: `Go test for ${target.name}`,
        type: 'snippet',
      }),
    );
  }

  const suffix = word.startsWith('Test') ? word.slice(4) : '';
  if (suffix) {
    const testName = `Test${suffix}`;
    push(
      snippetCompletion(buildGenericGoTestSnippet(testName), {
        label: testName,
        detail: 'Go test template',
        type: 'snippet',
      }),
    );
  } else {
    push(
      snippetCompletion(buildGenericGoTestSnippet(null), {
        label: 'TestXxx',
        detail: 'Go test template',
        type: 'snippet',
      }),
    );
  }

  return options;
}
