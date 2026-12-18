import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import EditorHeader from '../EditorHeader';

const baseProps = {
  filePath: 'README.md',
  projectPath: '/proj',
  isDirty: false,
  isMd: true,
  isHtml: false,
  isSvg: false,
  isJson: false,
  previewMode: 'translate' as const,
  onTogglePreview: vi.fn(),
  translatable: true,
  onViewModeChange: vi.fn(),
};

describe('EditorHeader — 外部来源 chip（子任务 2）', () => {
  it('origin 存在时渲染 label chip，tooltip 含根路径与完整文件路径', () => {
    render(
      <EditorHeader
        {...baseProps}
        filePath="/usr/local/go/src/fmt/print.go"
        projectPath="/repo"
        isMd={false}
        origin={{ kind: 'sdkStdlib', label: 'GOROOT', rootPath: '/usr/local/go/src' }}
      />,
    );

    const chip = screen.getByTestId('editor-origin-chip');
    expect(chip).toHaveTextContent('GOROOT');
    expect(chip).toHaveAttribute('title', expect.stringContaining('/usr/local/go/src'));
    expect(chip).toHaveAttribute(
      'title',
      expect.stringContaining('/usr/local/go/src/fmt/print.go'),
    );
  });

  it('无 origin（项目内文件）不渲染 chip', () => {
    render(<EditorHeader {...baseProps} />);
    expect(screen.queryByTestId('editor-origin-chip')).not.toBeInTheDocument();
  });
});

describe('EditorHeader — 三段式视图切换', () => {
  it('不渲染 AI 助手按钮', () => {
    render(<EditorHeader {...baseProps} />);

    expect(screen.queryByRole('button', { name: 'AI 助手' })).not.toBeInTheDocument();
  });

  it('translate 模式下点击 Source / Preview 回调对应模式', () => {
    const onViewModeChange = vi.fn();
    render(<EditorHeader {...baseProps} onViewModeChange={onViewModeChange} />);

    fireEvent.click(screen.getByRole('button', { name: 'Source' }));
    expect(onViewModeChange).toHaveBeenCalledWith('source');

    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(onViewModeChange).toHaveBeenCalledWith('preview');
  });

  it('preview 模式下点击 Translate 回调 translate', () => {
    const onViewModeChange = vi.fn();
    render(
      <EditorHeader {...baseProps} previewMode="preview" onViewModeChange={onViewModeChange} />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Translate' }));
    expect(onViewModeChange).toHaveBeenCalledWith('translate');
  });
});
