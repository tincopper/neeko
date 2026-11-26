import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { useGithubProviderPreference } from '../useGithubProviderPreference';

beforeEach(() => {
  window.localStorage.clear();
});

describe('useGithubProviderPreference', () => {
  it('shares a same-window toggle between Tasks and Settings consumers', () => {
    const first = renderHook(() => useGithubProviderPreference());
    const second = renderHook(() => useGithubProviderPreference());

    expect(first.result.current.enabled).toBe(false);
    expect(second.result.current.enabled).toBe(false);

    act(() => first.result.current.setEnabled(true));

    expect(first.result.current.enabled).toBe(true);
    expect(second.result.current.enabled).toBe(true);
    expect(window.localStorage.getItem('neeko.work-items.githubProvider')).toBe('true');
  });

  it('falls back to disabled when local storage is unavailable', () => {
    const descriptor = Object.getOwnPropertyDescriptor(window, 'localStorage');
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get: () => {
        throw new Error('SecurityError');
      },
    });

    const rendered = renderHook(() => useGithubProviderPreference());

    expect(rendered.result.current.enabled).toBe(false);

    Object.defineProperty(window, 'localStorage', descriptor);
  });
});
