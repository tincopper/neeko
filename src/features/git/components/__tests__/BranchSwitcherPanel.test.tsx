import { render, screen, fireEvent, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, beforeAll, afterEach } from 'vitest';

import type { GitBranchRef } from '@/shared/types';
import { createAppProviderWrapper } from '@/testing/AppProviderTestUtils';
import { flushMicrotasks } from '@/testing/async';

import BranchSwitcherPanel from '../BranchSwitcherPanel';

// copy-name 走 useCopyToClipboard（插件优先）；此处 mock 插件 writeText
const pluginWriteText = vi.fn();

vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({
  writeText: (...args: unknown[]) => pluginWriteText(...args),
  readText: vi.fn(),
}));

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

const local = (name: string): GitBranchRef => ({ kind: 'local', name });
const remote = (remoteName: string, name: string): GitBranchRef => ({
  kind: 'remote',
  remote: remoteName,
  name,
});

const MAIN = local('main');
const DEV = local('dev');
const ORIGIN_FEATURE_A = remote('origin', 'feature-a');
const ORIGIN_FEATURE_B = remote('origin', 'feature-b');

const defaultProps = {
  branches: [MAIN, DEV, ORIGIN_FEATURE_A, ORIGIN_FEATURE_B],
  currentBranch: 'main',
  favoriteBranches: ['dev'],
  aheadBehind: {},
  onCheckout: vi.fn(),
  onToggleFavorite: vi.fn(),
  onNewBranch: vi.fn(),
  onNewWorktree: vi.fn(),
  onClose: vi.fn(),
};

function renderPanel(props = {}) {
  return render(<BranchSwitcherPanel {...defaultProps} {...props} />, {
    wrapper: createAppProviderWrapper(),
  });
}

describe('BranchSwitcherPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('渲染所有分支', () => {
    renderPanel();
    expect(screen.getByText('main')).toBeInTheDocument();
    expect(screen.getByText('dev')).toBeInTheDocument();
    expect(screen.getByText('origin/feature-a')).toBeInTheDocument();
    expect(screen.getByText('origin/feature-b')).toBeInTheDocument();
  });

  it('搜索过滤分支', () => {
    renderPanel();
    const searchInput = screen.getByPlaceholderText('Search branches...');
    fireEvent.change(searchInput, { target: { value: 'feature' } });
    expect(screen.getByText('origin/feature-a')).toBeInTheDocument();
    expect(screen.getByText('origin/feature-b')).toBeInTheDocument();
    expect(screen.queryByText('main')).not.toBeInTheDocument();
    expect(screen.queryByText('dev')).not.toBeInTheDocument();
  });

  it('搜索忽略大小写', () => {
    renderPanel();
    const searchInput = screen.getByPlaceholderText('Search branches...');
    fireEvent.change(searchInput, { target: { value: 'MAIN' } });
    expect(screen.getByText('main')).toBeInTheDocument();
  });

  it('无匹配分支时显示空状态', () => {
    renderPanel();
    const searchInput = screen.getByPlaceholderText('Search branches...');
    fireEvent.change(searchInput, { target: { value: 'zzz' } });
    expect(screen.getByText('No branches found')).toBeInTheDocument();
  });

  it('空分支列表显示空状态', () => {
    renderPanel({ branches: [] });
    expect(screen.getByText('No branches found')).toBeInTheDocument();
  });

  it('当前分支用选中行底色 + accent 名字标记（不再是贴边竖条）', () => {
    renderPanel();
    const currentItem = screen.getByRole('option', { name: 'main' });
    expect(currentItem).toHaveClass('bg-bg-selected');
    // 名字单独着色：行块底色只表示「当前」，点名靠颜色与字重。
    expect(screen.getByText('main')).toHaveClass('text-accent-blue', 'font-semibold');
  });

  it('非当前分支不用选中行底色', () => {
    renderPanel();
    const devItem = screen.getByRole('option', { name: 'dev' });
    expect(devItem).not.toHaveClass('bg-bg-selected');
    expect(screen.getByText('dev')).not.toHaveClass('text-accent-blue');
  });

  it('点击分支触发 onCheckout 和 onClose', () => {
    const onCheckout = vi.fn();
    const onClose = vi.fn();
    renderPanel({ onCheckout, onClose });
    fireEvent.click(screen.getByText('dev'));
    expect(onCheckout).toHaveBeenCalledWith(DEV);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('点击当前分支不触发 onCheckout', () => {
    const onCheckout = vi.fn();
    renderPanel({ onCheckout });
    fireEvent.click(screen.getByText('main'));
    expect(onCheckout).not.toHaveBeenCalled();
  });

  it('点击星标切换收藏状态', () => {
    const onToggleFavorite = vi.fn();
    renderPanel({ onToggleFavorite });
    const star = screen.getByTitle('Remove from favorites');
    fireEvent.click(star);
    expect(onToggleFavorite).toHaveBeenCalledTimes(1);
  });

  it('收藏分支显示实心星', () => {
    renderPanel();
    const devStar = screen.getByTitle('Remove from favorites');
    expect(devStar).toBeInTheDocument();
    expect(devStar).toHaveTextContent('\u2605');
  });

  it('非收藏分支显示空心星', () => {
    renderPanel();
    const emptyStars = screen.getAllByTitle('Add to favorites');
    expect(emptyStars).toHaveLength(3);
    expect(emptyStars[0]).toHaveTextContent('\u2606');
  });

  it('显示 Local 和 Remote 分区', () => {
    renderPanel();
    expect(screen.getByText('Local')).toBeInTheDocument();
    expect(screen.getByText('Remote (origin)')).toBeInTheDocument();
    expect(screen.queryByText('Remote (upstream)')).not.toBeInTheDocument();
  });

  it('按真实 remote 名称建立独立分区', () => {
    renderPanel({
      branches: [MAIN, remote('origin', 'feature-a'), remote('upstream', 'release/v2')],
    });

    expect(screen.getByText('Remote (origin)')).toBeInTheDocument();
    expect(screen.getByText('Remote (upstream)')).toBeInTheDocument();
    expect(screen.getByText('upstream/release/v2')).toBeInTheDocument();
  });

  it('各分区显示分支', () => {
    renderPanel();
    expect(screen.getByText('dev')).toBeInTheDocument();
    expect(screen.getByText('origin/feature-a')).toBeInTheDocument();
    expect(screen.getByText('origin/feature-b')).toBeInTheDocument();
  });

  it('New Branch 按钮触发回调', () => {
    const onNewBranch = vi.fn();
    const onClose = vi.fn();
    renderPanel({ onNewBranch, onClose });
    fireEvent.click(screen.getByText('New Branch'));
    expect(onNewBranch).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('New Worktree 按钮触发回调', () => {
    const onNewWorktree = vi.fn();
    const onClose = vi.fn();
    renderPanel({ onNewWorktree, onClose });
    fireEvent.click(screen.getByText('New Worktree'));
    expect(onNewWorktree).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('Escape 键触发 onClose', () => {
    const onClose = vi.fn();
    renderPanel({ onClose });
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('ArrowDown 和 ArrowUp 移动焦点', () => {
    renderPanel();
    const combobox = screen.getByRole('combobox');

    // 新顺序: main (index 0), dev (index 1)。焦点用 ring 表达 —— 底色归「当前分支」状态，
    // 两者互不覆盖（当前分支也能被键盘聚焦）。
    fireEvent.keyDown(combobox, { key: 'ArrowDown' });
    expect(screen.getByRole('option', { name: 'main' })).toHaveClass('ring-1');

    fireEvent.keyDown(combobox, { key: 'ArrowDown' });
    expect(screen.getByRole('option', { name: 'dev' })).toHaveClass('ring-1');

    expect(screen.getByRole('option', { name: 'main' })).not.toHaveClass('ring-1');
  });

  it('Enter 键对当前分支不触发 checkout', () => {
    const onCheckout = vi.fn();
    renderPanel({ onCheckout });
    const combobox = screen.getByRole('combobox');
    // main 当前分支在 index 0，ArrowDown x1 到达
    fireEvent.keyDown(combobox, { key: 'ArrowDown' });
    fireEvent.keyDown(combobox, { key: 'Enter' });
    expect(onCheckout).not.toHaveBeenCalled();
  });

  it('Space 键触发收藏切换', () => {
    const onToggleFavorite = vi.fn();
    renderPanel({ onToggleFavorite });
    const combobox = screen.getByRole('combobox');
    fireEvent.keyDown(combobox, { key: 'ArrowDown' });
    fireEvent.keyDown(combobox, { key: ' ' });
    expect(onToggleFavorite).toHaveBeenCalledTimes(1);
  });

  it('右键菜单显示并触发 checkout', () => {
    const onCheckout = vi.fn();
    const onClose = vi.fn();
    renderPanel({ onCheckout, onClose });
    fireEvent.contextMenu(screen.getByText('dev'));
    expect(screen.getByText('Check Out')).toBeInTheDocument();
    expect(screen.getByText('Delete Branch')).toBeInTheDocument();
    expect(screen.getByText('Copy Branch Name')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Check Out'));
    expect(onCheckout).toHaveBeenCalledWith(DEV);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('右键菜单 Escape 关闭', () => {
    renderPanel();
    fireEvent.contextMenu(screen.getByText('dev'));
    expect(screen.getByText('Check Out')).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Escape' });
    expect(screen.queryByText('Check Out')).not.toBeInTheDocument();
  });

  it('右键非当前分支', () => {
    const onCheckout = vi.fn();
    renderPanel({ onCheckout });
    fireEvent.contextMenu(screen.getByText('main'));
    expect(screen.getByText('Check Out')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Check Out'));
    expect(onCheckout).not.toHaveBeenCalled();
  });

  it('右键菜单 copy name 调用 clipboard', async () => {
    pluginWriteText.mockResolvedValue(undefined);
    renderPanel();
    fireEvent.contextMenu(screen.getByText('dev'));
    fireEvent.click(screen.getByText('Copy Branch Name'));
    expect(pluginWriteText).toHaveBeenCalledWith('dev');
  });

  it('显示 ahead/behind 指示器（焦点行可见）', () => {
    const aheadBehind = {
      'local:dev': { ahead: 3, behind: 1 },
    };
    renderPanel({ aheadBehind });
    // ArrowDown x2 聚焦 dev (index 1)
    const combobox = screen.getByRole('combobox');
    fireEvent.keyDown(combobox, { key: 'ArrowDown' });
    fireEvent.keyDown(combobox, { key: 'ArrowDown' });
    expect(screen.getByTitle('3 ahead')).toBeInTheDocument();
    expect(screen.getByTitle('1 behind')).toBeInTheDocument();
  });

  it('当前分支显示 ahead/behind', () => {
    const aheadBehind = {
      'local:main': { ahead: 2, behind: 0 },
    };
    renderPanel({ aheadBehind });
    // main 为当前分支，新设计显示 ahead/behind
    expect(screen.getByTitle('2 ahead')).toBeInTheDocument();
  });
});

/**
 * 右键菜单的**共享组件契约**（不是「某个 div 长什么样」）。
 *
 * 曾经的实现是手写 `fixed` + `left/top = clientX/clientY`：零视口逻辑，在列表底部右键时
 * 菜单继续往下长、越出窗口（Delete / Copy Name 点不到）。契约收在
 * `shared/components/ContextMenu`：视口夹紧 + 超长滚动 + portal + Escape/外部点击。
 */
describe('右键菜单契约', () => {
  function setViewportHeight(height: number): void {
    Object.defineProperty(window, 'innerHeight', { value: height, configurable: true });
  }

  function menuNode(): HTMLElement {
    return screen.getByTestId('context-menu');
  }

  afterEach(() => {
    setViewportHeight(768);
  });

  it('列表底部右键时菜单只上移溢出量夹紧到视口底边（不翻到光标上方）', () => {
    setViewportHeight(800);
    renderPanel();
    fireEvent.contextMenu(screen.getByText('origin/feature-b'), {
      clientX: 100,
      clientY: 700,
    });

    const top = Number.parseFloat(getComputedStyle(menuNode()).top);
    // 指针在 700：放不下时仅上移溢出量（top = vh - height - margin < 700），指针仍在菜单纵向范围内，且不越过视口顶。
    expect(top).toBeLessThan(700);
    expect(top).toBeGreaterThanOrEqual(4);
    // 极端情况（菜单高于视口）由 max-height + 滚动兜住，而不是溢出。
    expect(getComputedStyle(menuNode()).maxHeight).not.toBe('');
  });

  it('菜单 portal 到 body，且不再自带全屏背板', () => {
    renderPanel();
    fireEvent.contextMenu(screen.getByText('dev'));

    // portal 到 body：菜单不在面板容器内（否则会被 `overflow-hidden` 裁剪）。
    expect(document.body).toContainElement(menuNode());
    expect(screen.getByRole('listbox')).not.toContainElement(menuNode());
    // 不再自带全屏背板 —— 外部点击由共享组件的 document 监听处理。
    expect(screen.queryByLabelText('Close context menu')).not.toBeInTheDocument();
  });

  it('未实现的菜单项是禁用的（不再是可以点的空操作）', () => {
    renderPanel();
    fireEvent.contextMenu(screen.getByText('dev'));

    const disabled = screen
      .getAllByRole('menuitem')
      .filter((item) => item.getAttribute('aria-disabled') === 'true')
      .map((item) => item.textContent);
    expect(disabled).toEqual([
      'Check Out in New Worktree',
      'New Branch from This Branch...',
      'Compare with Current Branch',
      'Pull',
      'Push',
      'Merge into Current Branch',
      'Rebase Current Branch onto This Branch',
      'Rename Branch...',
      'Delete Branch',
    ]);
    expect(screen.getByText('Check Out')).toBeInTheDocument();
    expect(screen.getByText('Copy Branch Name')).toBeInTheDocument();
  });

  it('Escape 先关菜单、面板仍在；再 Escape 才关面板', () => {
    const onClose = vi.fn();
    renderPanel({ onClose });
    fireEvent.contextMenu(screen.getByText('dev'));
    expect(screen.getByText('Check Out')).toBeInTheDocument();

    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Escape' });
    expect(screen.queryByText('Check Out')).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('分支菜单动作接线（menuActions / handlers）', () => {
  function makeHandlers() {
    return {
      submitNewBranchFrom: vi.fn().mockResolvedValue(true),
      submitRename: vi.fn().mockResolvedValue(true),
      submitDelete: vi.fn().mockResolvedValue('ok' as const),
      submitCheckoutInNewWorktree: vi.fn().mockResolvedValue(true),
      onMergeBranch: vi.fn(),
      onRebaseBranch: vi.fn(),
    };
  }

  it('无 menuActions/handlers 时仅 Check Out 与 Copy 可用（其余禁用）', () => {
    renderPanel();
    fireEvent.contextMenu(screen.getByText('dev'));
    const disabled = screen
      .getAllByRole('menuitem')
      .filter((item) => item.getAttribute('aria-disabled') === 'true')
      .map((item) => item.textContent);
    expect(disabled).toContain('Pull');
    expect(disabled).toContain('Push');
    expect(disabled).toContain('Merge into Current Branch');
    expect(disabled).not.toContain('Check Out');
    expect(disabled).not.toContain('Copy Branch Name');
  });

  it('点击 Merge 调用 handlers.onMergeBranch', () => {
    const handlers = makeHandlers();
    renderPanel({ handlers });
    fireEvent.contextMenu(screen.getByText('dev'));
    fireEvent.click(screen.getByText('Merge into Current Branch'));
    expect(handlers.onMergeBranch).toHaveBeenCalledWith(DEV);
  });

  it('点击 Rename Branch... 打开预填对话框并可提交', async () => {
    const handlers = makeHandlers();
    renderPanel({ handlers });
    fireEvent.contextMenu(screen.getByText('dev'));
    fireEvent.click(screen.getByText('Rename Branch...'));
    await act(async () => {
      await flushMicrotasks();
    });
    const input = screen.getByLabelText('New branch name');
    expect(input).toHaveValue('dev');
    fireEvent.change(input, { target: { value: 'develop' } });
    fireEvent.click(screen.getByRole('button', { name: 'Rename Branch' }));
    await vi.waitFor(() => expect(handlers.submitRename).toHaveBeenCalledWith(DEV, 'develop'));
  });

  it('点击 Delete Branch 打开确认框', async () => {
    const handlers = makeHandlers();
    renderPanel({ handlers });
    fireEvent.contextMenu(screen.getByText('dev'));
    fireEvent.click(screen.getByText('Delete Branch'));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByText(/Delete branch/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await vi.waitFor(() => expect(handlers.submitDelete).toHaveBeenCalledWith(DEV, false));
  });

  it('menuActions 注入 pull/push 时当前分支行 Pull/Push 可用并触发回调', () => {
    const onPullCurrent = vi.fn();
    const onPushBranch = vi.fn();
    const handlers = makeHandlers();
    renderPanel({ handlers, menuActions: { onPullCurrent, onPushBranch } });
    fireEvent.contextMenu(screen.getByText('main'));
    fireEvent.click(screen.getByText('Pull'));
    expect(onPullCurrent).toHaveBeenCalledTimes(1);
  });

  it('状态栏形态（有 handlers、无 pull/push）Pull/Push 禁用', () => {
    const handlers = makeHandlers();
    renderPanel({ handlers });
    fireEvent.contextMenu(screen.getByText('main'));
    const disabled = screen
      .getAllByRole('menuitem')
      .filter((item) => item.getAttribute('aria-disabled') === 'true')
      .map((item) => item.textContent);
    expect(disabled).toContain('Pull');
    expect(disabled).toContain('Push');
    // 当前分支的 Rename / Push-by-host... Push 无 host 回调禁用，但 Rename 可用
    expect(disabled).not.toContain('Rename Branch...');
  });
});
