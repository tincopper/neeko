import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { useSymbolNavStore } from '../store/symbolNavStore';
import { SymbolNavPalette } from '../SymbolNavPalette';

afterEach(() => {
  useSymbolNavStore.getState().close();
});

describe('SymbolNavPalette — workspaceSymbols', () => {
  it('占位文案 / 空态 / 截断提示', () => {
    useSymbolNavStore.setState({
      open: true,
      mode: 'workspaceSymbols',
      title: 'Go to Symbol',
      query: '',
      items: [],
      loading: false,
      truncated: true,
    });

    render(<SymbolNavPalette />);

    expect(screen.getByPlaceholderText('Search symbols…')).toBeInTheDocument();
    expect(screen.getByText('No symbols found')).toBeInTheDocument();
    expect(screen.getByText('More results available — refine your query.')).toBeInTheDocument();
  });

  it('无截断时不显示收窄提示', () => {
    useSymbolNavStore.setState({
      open: true,
      mode: 'workspaceSymbols',
      title: 'Go to Symbol',
      query: '',
      items: [],
      loading: false,
      truncated: false,
    });

    render(<SymbolNavPalette />);

    expect(
      screen.queryByText('More results available — refine your query.'),
    ).not.toBeInTheDocument();
  });
});
