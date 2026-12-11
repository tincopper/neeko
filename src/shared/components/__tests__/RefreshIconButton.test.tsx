import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { RefreshIconButton } from '../RefreshIconButton';

const sizes = [
  ['xs', 'size-5', '12'],
  ['sm', 'size-6', '13'],
  ['md', 'size-7', '14'],
] as const;

describe('RefreshIconButton', () => {
  it('renders a static refresh icon when idle and a spinning icon while refreshing', () => {
    const { rerender } = render(
      <RefreshIconButton label="Refresh projects" onRefresh={vi.fn()} refreshing={false} />,
    );

    const button = screen.getByRole('button', { name: 'Refresh projects' });
    const icon = within(button).getByTestId('refresh-icon');

    expect(icon).not.toHaveClass('animate-spin');
    expect(button).toBeEnabled();

    rerender(<RefreshIconButton label="Refresh projects" onRefresh={vi.fn()} refreshing={true} />);

    expect(
      within(screen.getByRole('button', { name: 'Refresh projects' })).getByTestId('refresh-icon'),
    ).toHaveClass('animate-spin');
    expect(screen.getByRole('button', { name: 'Refresh projects' })).toBeDisabled();
  });

  it('combines an external disabled reason with the in-flight state', () => {
    const onRefresh = vi.fn();
    render(
      <RefreshIconButton
        label="Refresh projects"
        onRefresh={onRefresh}
        refreshing={false}
        disabled
      />,
    );

    const button = screen.getByRole('button', { name: 'Refresh projects' });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it('uses the accessible label as the default title and keeps the icon out of the name', () => {
    render(<RefreshIconButton label="Refresh projects" onRefresh={vi.fn()} refreshing={false} />);

    const button = screen.getByRole('button', { name: 'Refresh projects' });
    expect(button).toHaveAttribute('aria-label', 'Refresh projects');
    expect(button).toHaveAttribute('title', 'Refresh projects');
    expect(within(button).getByTestId('refresh-icon')).toHaveAttribute('aria-hidden', 'true');
  });

  it('allows a legacy icon test id and an explicit title', () => {
    render(
      <RefreshIconButton
        label="Refresh work items"
        title="Reload work items"
        data-testid="icon-refresh"
        onRefresh={vi.fn()}
        refreshing={false}
      />,
    );

    const button = screen.getByRole('button', { name: 'Refresh work items' });
    expect(button).toHaveAttribute('title', 'Reload work items');
    expect(within(button).getByTestId('icon-refresh')).toBeInTheDocument();
  });

  it.each(sizes)('uses the %s geometry and icon size', (size, geometry, iconSize) => {
    render(
      <RefreshIconButton
        label={`Refresh ${size}`}
        onRefresh={vi.fn()}
        refreshing={false}
        size={size}
      />,
    );

    const button = screen.getByRole('button', { name: `Refresh ${size}` });
    expect(button).toHaveClass(geometry);
    expect(within(button).getByTestId('refresh-icon')).toHaveAttribute('width', iconSize);
    expect(within(button).getByTestId('refresh-icon')).toHaveAttribute('height', iconSize);
  });

  it('calls the refresh handler when enabled', () => {
    const onRefresh = vi.fn();
    render(<RefreshIconButton label="Refresh projects" onRefresh={onRefresh} refreshing={false} />);

    fireEvent.click(screen.getByRole('button', { name: 'Refresh projects' }));
    expect(onRefresh).toHaveBeenCalledOnce();
  });
});
