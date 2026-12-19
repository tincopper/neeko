import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { CodeSnippet } from '@/shared/types';

import CodeModulesSection from '../CodeModulesSection';

const existing: CodeSnippet = {
  id: 's1',
  name: 'Log',
  prefix: 'log',
  body: 'console.log(${1})',
  languages: ['typescript'],
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('CodeModulesSection', () => {
  it('新增代码模块并回传完整字段', () => {
    const onChange = vi.fn();
    render(<CodeModulesSection modules={[]} onChange={onChange} />);

    fireEvent.change(screen.getByLabelText('Code module name'), { target: { value: 'Todo' } });
    fireEvent.change(screen.getByLabelText('Code module prefix'), { target: { value: 'todo' } });
    fireEvent.change(screen.getByLabelText('Code module language'), {
      target: { value: 'go' },
    });
    fireEvent.change(screen.getByLabelText('Code module description'), {
      target: { value: 'Go TODO' },
    });
    fireEvent.change(screen.getByLabelText('Code module body'), {
      target: { value: '// TODO: ${1}' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add module' }));

    expect(onChange).toHaveBeenCalledWith([
      expect.objectContaining({
        name: 'Todo',
        prefix: 'todo',
        languages: ['go'],
        description: 'Go TODO',
        body: '// TODO: ${1}',
        enabled: true,
      }),
    ]);
  });

  it('缺少必填字段时不保存并显示提示', () => {
    const onChange = vi.fn();
    render(<CodeModulesSection modules={[]} onChange={onChange} />);

    fireEvent.change(screen.getByLabelText('Code module name'), { target: { value: 'Todo' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add module' }));

    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByText(/Name, prefix and body are required/)).toBeInTheDocument();
  });

  it('编辑已有模块保持 id 与启用状态', () => {
    const onChange = vi.fn();
    render(<CodeModulesSection modules={[existing]} onChange={onChange} />);

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Code module name'), { target: { value: 'Log2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save module' }));

    expect(onChange).toHaveBeenCalledWith([
      expect.objectContaining({ id: 's1', name: 'Log2', prefix: 'log', enabled: true }),
    ]);
  });

  it('启停与删除直接回传新数组', () => {
    const onChange = vi.fn();
    render(<CodeModulesSection modules={[existing]} onChange={onChange} />);

    fireEvent.click(screen.getByLabelText('Enable Log'));
    expect(onChange).toHaveBeenCalledWith([{ ...existing, enabled: false }]);

    onChange.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(onChange).toHaveBeenCalledWith([]);
  });
});
