import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { usePanelDeselect } from '../usePanelDeselect';

function Harness({
  handleSelectNode,
  clearSelection,
}: {
  handleSelectNode: (path: string, isDir: boolean) => void;
  clearSelection: () => void;
}) {
  const { panelRef, handlePanelBackgroundClick } = usePanelDeselect({
    handleSelectNode,
    clearSelection,
  });
  return (
    <div
      ref={panelRef}
      role="presentation"
      onClick={handlePanelBackgroundClick}
      data-testid="panel"
    >
      <div data-testid="blank" />
      <button type="button" data-testid="btn">
        Btn
      </button>
    </div>
  );
}

describe('usePanelDeselect', () => {
  it('点击面板空白（非交互区域）选中项目根', () => {
    const handleSelectNode = vi.fn();
    render(<Harness handleSelectNode={handleSelectNode} clearSelection={vi.fn()} />);
    fireEvent.click(screen.getByTestId('blank'));
    expect(handleSelectNode).toHaveBeenCalledWith('', true);
  });

  it('点击面板内交互控件不触发选中根', () => {
    const handleSelectNode = vi.fn();
    render(<Harness handleSelectNode={handleSelectNode} clearSelection={vi.fn()} />);
    fireEvent.click(screen.getByTestId('btn'));
    expect(handleSelectNode).not.toHaveBeenCalled();
  });

  it('点击面板内不触发全局清除，点击面板外触发', () => {
    const clearSelection = vi.fn();
    render(<Harness handleSelectNode={vi.fn()} clearSelection={clearSelection} />);
    fireEvent.click(screen.getByTestId('blank'));
    expect(clearSelection).not.toHaveBeenCalled();

    fireEvent.click(document.body);
    expect(clearSelection).toHaveBeenCalledTimes(1);
  });

  it('卸载后移除 document 点击监听', () => {
    const clearSelection = vi.fn();
    const { unmount } = render(
      <Harness handleSelectNode={vi.fn()} clearSelection={clearSelection} />,
    );
    unmount();
    fireEvent.click(document.body);
    expect(clearSelection).not.toHaveBeenCalled();
  });

  it('点击面板外元素时：先清选中，再执行该元素自己的点击处理（捕获阶段）', () => {
    // 回归：点击编辑器 tab 切换文件时，这次点击在面板外。若在冒泡阶段清选中，
    // 会晚于 React 离散事件同步 flush 的自动定位 effect（定位刚选中就被清空）——
    // 表现为工作区文件切 tab 后不自动定位，而外部树（选中态不受本回调影响）正常。
    const order: string[] = [];
    const clearSelection = vi.fn(() => order.push('clear'));
    render(
      <>
        <Harness handleSelectNode={vi.fn()} clearSelection={clearSelection} />
        <button type="button" data-testid="outside" onClick={() => order.push('onClick')}>
          Out
        </button>
      </>,
    );

    fireEvent.click(screen.getByTestId('outside'));

    expect(order).toEqual(['clear', 'onClick']);
  });
});
