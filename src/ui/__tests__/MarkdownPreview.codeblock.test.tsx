/*
 * 本文件断言的是**结构关系**（header 与代码区是否兄弟、DOM 里 pre 的层数、行内代码
 * 是否被套上外框），Testing Library 的查询 API 只能表达「有没有」，表达不了「谁包着谁」。
 * 仓库内同类结构断言（AppCenter / AgentsInlineEdit / DiagnosticsPanel）一律走 Node 访问，
 * 故本文件整体关闭 no-node-access，而不是逐行加注释。
 */
/* eslint-disable testing-library/no-node-access -- 结构关系断言（DOM 层级） */
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createAppProviderWrapper } from '@/testing/AppProviderTestUtils';
import { MarkdownPreview } from '@/ui/MarkdownPreview';

vi.mock('mermaid', () => ({ default: { initialize: vi.fn(), render: vi.fn() } }));
vi.mock('plantuml-encoder', () => ({ default: { encode: vi.fn(() => 'abc') } }));
vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({
  writeText: vi.fn(async () => {}),
}));

beforeEach(() => {
  vi.clearAllMocks();
});

/**
 * 取围栏代码块的结构节点。
 *
 * 「header 与代码区是兄弟、DOM 里只有一层 pre」是**结构关系**事实，
 * Testing Library 的查询 API 表达不了层级，只能用 Node 访问（与仓库内同类断言一致）。
 */
function codeBlockStructure() {
  const header = document.querySelector('.md-code-head');
  const frame = document.querySelector('.md-code-block');
  const pres = Array.from(document.querySelectorAll('pre'));
  return { header, frame, pres };
}

/**
 * 围栏代码块的版式契约：**一个外框**。
 *
 * 历史版式把语言标签用 `translate-y-[-100%]` 顶到 `pre` 外面，`pre` 自己又带边框 ——
 * 语言标签落在框外、代码区落在框内，视觉上出现「外框 + 内框」两层（用户截图反馈）。
 * 另有一层更隐蔽：`code` 组件返回带边框的容器时，react-markdown 仍会保留自己的 `pre`，
 * 于是 DOM 变成 `pre > div(框) > pre > code`。
 * 现在统一为：`pre` 组件承接围栏块，外框只有一个 `.md-code-block`，
 * 语言标签与复制按钮共处 header 行，代码区是 header 的兄弟。
 */
describe('MarkdownPreview 围栏代码块版式', () => {
  const content = '```tsx\nconst a = 1;\n```';

  it('语言标签与复制按钮在同一 header 行内，且该行不含代码区', () => {
    render(<MarkdownPreview content={content} theme="dark" />, {
      wrapper: createAppProviderWrapper(),
    });

    const { header } = codeBlockStructure();
    const copyButton = screen.getByRole('button', { name: /copy/i });

    expect(header).toBeInTheDocument();
    expect(copyButton.parentElement).toBe(header);
    expect(header?.querySelector('pre')).toBeNull();
  });

  it('代码区与 header 是同一容器的兄弟节点（单层外框，不再嵌套第二个框）', () => {
    render(<MarkdownPreview content={content} theme="dark" />, {
      wrapper: createAppProviderWrapper(),
    });

    const { header, frame, pres } = codeBlockStructure();

    expect(frame).toBeInTheDocument();
    expect(pres).toHaveLength(1);
    expect(header?.parentElement).toBe(frame);
    expect(pres[0].parentElement).toBe(frame);
  });

  it('语言标签前渲染对应语言的图标（复用文件图标表）', () => {
    render(<MarkdownPreview content={content} theme="dark" />, {
      wrapper: createAppProviderWrapper(),
    });

    const label = screen.getByText('tsx');
    const icon = label.parentElement?.querySelector('img');

    expect(icon).toBeInTheDocument();
    expect(icon?.getAttribute('src')).toBe('/icons/react-typescript.svg');
    // 图标是装饰性的：语言名已在旁边以文字给出，不该被读屏器重复朗读
    expect(icon?.getAttribute('alt')).toBe('');
  });

  it('无语言标注的围栏块也走同一版式，标签回退为 text', () => {
    render(<MarkdownPreview content={'```\nplain\n```'} theme="dark" />, {
      wrapper: createAppProviderWrapper(),
    });

    // eslint-disable-next-line testing-library/no-node-access -- 结构关系断言（DOM 层级）
    // eslint-disable-next-line testing-library/no-node-access -- 结构关系断言（DOM 层级）
    expect(document.querySelectorAll('pre')).toHaveLength(1);
    expect(screen.getByText('text')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /copy/i })).toBeInTheDocument();
  });

  it('行内代码不套外框，也不渲染 header / 复制按钮', () => {
    render(<MarkdownPreview content={'use `inline` code here'} theme="dark" />, {
      wrapper: createAppProviderWrapper(),
    });

    // eslint-disable-next-line testing-library/no-node-access -- 结构关系断言（DOM 层级）
    expect(document.querySelector('.md-code-block')).toBeNull();
    expect(screen.queryByRole('button', { name: /copy/i })).not.toBeInTheDocument();
    expect(screen.getByText('inline').tagName).toBe('CODE');
  });
});
