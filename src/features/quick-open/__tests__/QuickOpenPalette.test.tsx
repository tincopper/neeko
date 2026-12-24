import { render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { QuickOpenPalette } from '../QuickOpenPalette';
import { useQuickOpenStore } from '../store/quickOpenStore';

afterEach(() => {
  useQuickOpenStore.getState().closePalette();
});

describe('QuickOpenPalette — 文件图标', () => {
  it('Recent Files 列表项按文件名渲染对应文件类型图标', () => {
    useQuickOpenStore.setState({
      open: true,
      mode: 'recentFiles',
      query: '',
      loading: false,
      selectedIndex: 0,
      items: [
        {
          id: 'recent:/repo/LC23_test.go',
          label: 'LC23_test.go',
          description: '/repo/LC23_test.go',
          payload: '/repo/LC23_test.go',
        },
        {
          id: 'recent:/repo/main.rs',
          label: 'main.rs',
          description: '/repo/main.rs',
          payload: '/repo/main.rs',
        },
      ],
    });

    render(<QuickOpenPalette />);

    const options = screen.getAllByRole('option');
    expect(options).toHaveLength(2);
    const goIcon = within(options[0]!).getByRole('presentation');
    expect(goIcon).toHaveAttribute('src', '/icons/go.svg');
    expect(goIcon).toHaveAttribute('alt', '');
    const rustIcon = within(options[1]!).getByRole('presentation');
    expect(rustIcon).toHaveAttribute('src', '/icons/rust.svg');
  });
});
