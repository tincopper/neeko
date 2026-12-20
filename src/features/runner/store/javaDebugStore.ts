/**
 * Java 专属调试会话状态与动作。
 *
 * JDTLS 能力与 Java 语言前置仍归 Java 域；operation admission、attempt/session
 * projection 和 pending 生命周期统一由 debug store operation coordinator 管理。
 */
import { create } from 'zustand';

import type { ProjectId } from '@/shared/utils/workspaceRef';

import { javaRequestOf } from '../debug/mapping';
import { activeWorkspaceRoot } from '../exec/context';
import { failDebugSession } from '../exec/debugConsole';
import type { DapSessionInfo, JavaDebugStartResult, JavaJdtlsTarget } from '../types';

import { useDebugStore } from './debugStore';

interface JavaDebugState {
  zeroTestReportedBySession: Record<string, true>;
  resetSession: (sessionId?: string) => void;
  hasZeroTestReported: (sessionId: string) => boolean;
  markZeroTestReported: (sessionId: string) => void;
  startJavaDebug: (
    projectId: ProjectId,
    target: JavaJdtlsTarget,
    submissionKey?: string,
  ) => Promise<JavaDebugStartResult | undefined>;
}

export const useJavaDebugStore = create<JavaDebugState>((set, get) => ({
  zeroTestReportedBySession: {},

  resetSession: (sessionId) => {
    if (!sessionId) return;
    set((state) => {
      const zeroTestReportedBySession = { ...state.zeroTestReportedBySession };
      delete zeroTestReportedBySession[sessionId];
      return { zeroTestReportedBySession };
    });
  },

  hasZeroTestReported: (sessionId) => !!get().zeroTestReportedBySession[sessionId],

  markZeroTestReported: (sessionId) =>
    set((state) => ({
      zeroTestReportedBySession: { ...state.zeroTestReportedBySession, [sessionId]: true },
    })),

  startJavaDebug: async (projectId, target, submissionKey) => {
    const request = javaRequestOf(
      projectId,
      activeWorkspaceRoot(projectId),
      target,
      submissionKey ?? null,
    );
    try {
      const response = await useDebugStore.getState().startJavaOperation(request, {
        originSource: target.originSource ?? null,
        submissionKey: request.submissionKey,
      });
      if (!response) return undefined;
      if (response.outcome.kind === 'session') {
        const session: DapSessionInfo = response.outcome.session;
        useDebugStore
          .getState()
          .setLastLaunch({ projectId, label: target.testName, kind: 'jdtls' }, session.sessionId);
      }
      return response.outcome;
    } catch (error) {
      failDebugSession({ projectId, message: String(error).replace(/^Error:\s*/, '') });
      return undefined;
    }
  },
}));
