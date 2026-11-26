import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_CONFIG } from '@/features/settings/api/appConfigNormalize';
import SettingsView from '@/features/settings/components/SettingsView';
import { AppProvider } from '@/shared/contexts';
import { useAgentStore } from '@/shared/store/agentStore';
import { useProjectStore } from '@/shared/store/projectStore';

beforeEach(() => {
  useAgentStore.setState({ agents: [], loading: false });
  useProjectStore.setState({ projects: [], activeProject: null });
});

describe('SettingsView', () => {
  it('opens Integrations from the real settings sidebar', async () => {
    const user = userEvent.setup();
    render(
      <AppProvider
        value={{
          config: DEFAULT_CONFIG,
          customThemes: [],
          agents: [],
          agentInstalledMap: {},
          loading: false,
          ideCommandOverrides: {},
          showToast: vi.fn(),
          saveConfig: vi.fn().mockResolvedValue(undefined),
        }}
      >
        <SettingsView />
      </AppProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'Integrations' }));

    expect(screen.getByRole('heading', { name: 'Integrations' })).toBeInTheDocument();
    expect(screen.getByText('Local Tasks')).toBeInTheDocument();
  });
});
