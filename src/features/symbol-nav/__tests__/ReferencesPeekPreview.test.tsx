/**
 * ReferencesPeekPreview：只读 CodeMirror 预览（语言高亮复用共享语言扩展）。
 * 真实语言包断言高亮 token；未知后缀回落纯文本，不抛错。
 */
import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { ReferencesPeekPreview } from '../ReferencesPeekPreview';

const GO_PROPS = {
  filePath: '/proj/a.go',
  lines: ['package main', '', 'func myFn() {', '\tfmt.Println(1)', '}'],
  baseLine0: 10,
  matchLineIdx: 2,
  matchStartChar: 5,
  matchEndChar: 9,
};

describe('ReferencesPeekPreview', () => {
  it('should_highlight_syntax_tokens_with_shared_language', async () => {
    render(<ReferencesPeekPreview {...GO_PROPS} />);
    // Go 关键字经真实语言包切分为独立 token（与编辑器同源；纯文本渲染不会切分）。
    // 真实外部边界：语言包经 `import('@codemirror/lang-go')` 动态加载（Vite transform + 磁盘 I/O），
    // 不保证在固定轮数的微任务 / 宏任务内完成 —— 故用 `findBy*` 条件收敛（spec 的「动态 import」豁免）。
    expect(await screen.findByText('func')).toBeInTheDocument();
  });

  it('should_render_lines_with_offset_numbers_and_match_mark', async () => {
    render(<ReferencesPeekPreview {...GO_PROPS} />);
    // 行号 = baseLine0 + n（1-based）；EditorView 要等语言包 import 落地才创建。
    expect(await screen.findByText('13')).toBeInTheDocument();
    const preview = await screen.findByTestId('peek-preview');
    expect(preview).toHaveTextContent('fmt.Println(1)');
    expect(await screen.findByTestId('peek-match')).toHaveTextContent('myFn');
    // 单滚动条：宿主只定界，滚动交还 CM 原生 scroller
    expect(preview.className).toMatch(/overflow-hidden/);
    expect(preview.className).not.toMatch(/overflow-y-auto/);
  });

  it('should_render_plain_text_when_language_unknown', async () => {
    render(
      <ReferencesPeekPreview
        filePath="/proj/READMEXYZ"
        lines={['hello world']}
        baseLine0={0}
        matchLineIdx={0}
        matchStartChar={0}
        matchEndChar={5}
      />,
    );
    // 未知后缀也要等回落语言包（`@codemirror/language` + properties）动态 import 落地。
    // 用 `peek-match` 收敛：它只在 EditorView 建好后出现（宿主 div 一挂载就在，不能作为收敛信号）。
    expect(await screen.findByTestId('peek-match')).toHaveTextContent('hello');
    expect(screen.getByTestId('peek-preview')).toHaveTextContent('hello world');
  });

  it('should_render_fallback_when_no_lines', () => {
    render(<ReferencesPeekPreview {...GO_PROPS} lines={[]} />);
    expect(screen.getByText('Preview unavailable')).toBeInTheDocument();
  });

  it('should_update_content_when_item_changes', async () => {
    const { rerender } = render(<ReferencesPeekPreview {...GO_PROPS} />);
    // 内容断言用 `waitFor` 重试：视图要等语言包 import 落地才建（宿主 div 一挂载就在）。
    await waitFor(() => {
      expect(screen.getByTestId('peek-preview')).toHaveTextContent('fmt.Println(1)');
    });
    rerender(
      <ReferencesPeekPreview
        {...GO_PROPS}
        filePath="/proj/c.go"
        lines={['other := call()']}
        baseLine0={10}
        matchLineIdx={0}
        matchStartChar={9}
        matchEndChar={13}
      />,
    );
    // 切换条目会重建视图（旧视图已同步销毁），同样要等语言包 import 落地。
    await waitFor(() => {
      expect(screen.getByTestId('peek-preview')).toHaveTextContent('other := call()');
    });
  });
});
