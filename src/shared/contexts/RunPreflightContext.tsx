import React, { createContext, useContext } from 'react';

import type { WorkspaceSession } from '@/shared/utils/workspaceRef';

/** App-level preflight: persist the requested workspace's dirty editor files. */
export type RunPreflight = (workspace: WorkspaceSession) => Promise<boolean>;

const RunPreflightContext = createContext<RunPreflight>(async () => false);

export function RunPreflightProvider({
  value,
  children,
}: {
  value: RunPreflight;
  children?: React.ReactNode;
}) {
  return <RunPreflightContext.Provider value={value}>{children}</RunPreflightContext.Provider>;
}

export function useRunPreflight(): RunPreflight {
  return useContext(RunPreflightContext);
}
