/**
 * Java 专属调试会话状态与动作（**语言会话记忆**，方案 B 阶段 4）。
 *
 * 自写 host（A 路径）已于 2026-12-03 下线：Java 调试只经 JDTLS 的 java-debug（B'）。
 * 本 store 只剩「零用例终态闩锁」与 JDTLS 启动动作。
 *
 * 通用会话/面板/console 仍归 [`useDebugStore`]（唯一写入方），本 store 通过它的公开方法
 * 落库（`attachSession` / `setPanelError` / `resetSession`），不直接改其 state —— 以保留
 * 面板互斥等既有语义。
 */
import { create } from 'zustand';

import { useNotificationStore } from '@/shared/store/notificationStore';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import { debugJavaStart } from '../api/debugApi';
import type { DebugRunRecipe } from '../debug/contracts';
import { registerJavaRecipeReplayer } from '../debug/replay';
import { activeWorkspaceRoot } from '../exec/context';
import { failDebugSession } from '../exec/debugConsole';
import type { DapSessionInfo, JavaDebugStartResult, JavaJdtlsTarget } from '../types';

import {
  hasLiveSessionForConfig,
  hasLiveSubmission,
  isProjectLaunchBusy,
  waitForNoLiveSubmission,
} from './debug/sessionSelectors';
import { useDebugStore } from './debugStore';

interface JavaDebugState {
  /** 零用例终态闩锁按 DAP session 身份保存。 */
  zeroTestReportedBySession: Record<string, true>;
  /** 移除单个 session 的语言态；不影响其他 Java session。 */
  resetSession: (sessionId?: string) => void;
  /** 「零用例即终止」的 session-local 闩锁。 */
  hasZeroTestReported: (sessionId: string) => boolean;
  markZeroTestReported: (sessionId: string) => void;
  /**
   * JDTLS 后端：能力探测 → 直连 JDTLS 内 DAP 端口 → `launch`（三态原样返回）。
   * `undefined` = 被在途启动链拦截（评审 P3 互斥位），调用方视同无事发生。
   */
  startJavaDebug: (
    projectId: ProjectId,
    target: JavaJdtlsTarget,
    submissionKey?: string,
  ) => Promise<JavaDebugStartResult | undefined>;
}

/** info/error 级通知（warming 需要非错误提示）。 */
function notify(type: 'info' | 'error', message: string) {
  useNotificationStore
    .getState()
    .addNotification({ type: type === 'info' ? 'info' : 'error', title: 'Debug', message });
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
    // 互斥位 + 重复提交校验：JDTLS 是独立链（不经过 startWithConfig），自行 check+set+finally（评审 P3）。
    if (isProjectLaunchBusy(useDebugStore.getState(), projectId)) return undefined;
    // 同目标已有 live 会话 → 排队等它结束再走 JDTLS 启动链（重跑不被丢弃）。
    // 无提交键的旧记录靠 configName（= 发给后端的 testName）兜底判定。
    if (
      hasLiveSubmission(useDebugStore.getState(), projectId, submissionKey) ||
      hasLiveSessionForConfig(useDebugStore.getState(), projectId, target.testName)
    ) {
      try {
        await waitForNoLiveSubmission(useDebugStore, projectId, {
          submissionKey,
          configName: target.testName,
        });
      } catch (error) {
        failDebugSession({ projectId, message: String(error) });
        return undefined;
      }
    }
    useDebugStore.getState().setLaunchingFor(projectId, true);
    try {
      const debug = useDebugStore.getState();
      debug.beginLaunch(projectId);
      debug.pushLaunchConsole(projectId, 'sys', `JDTLS backend: probing ${target.probeClass} …`);
      const result = await debugJavaStart(projectId, activeWorkspaceRoot(projectId), target);
      if (result.kind === 'session') {
        const session: DapSessionInfo = result.session;
        debug.attachSession(session, target.originSource ?? null, submissionKey ?? null);
        debug.completeLaunch(projectId, session.sessionId);
        debug.pushSessionConsole(
          session.sessionId,
          'sys',
          `Started: ${session.configName} (${session.status})`,
        );
        // 登记 Rerun 意图（重放 = 重新走 JDTLS 链；仅成功启动后登记，失败不覆盖）。
        const recipe: DebugRunRecipe = {
          kind: 'java',
          projectId,
          target,
          submissionKey: submissionKey ?? null,
        };
        useDebugStore
          .getState()
          .setLastLaunch({ projectId, label: target.testName, recipe }, session.sessionId);
        return result;
      }
      if (result.kind === 'warming') {
        // 探测**立即返回**（无挂起调用 → 无可取消的 loading）；重试 = 再点一次 Debug。
        const msg = `JDTLS backend is warming up: ${result.detail}. Click Debug again to retry.`;
        notify('info', msg);
        debug.pushLaunchConsole(projectId, 'sys', msg);
        debug.beginFlow(projectId, 'console');
        return result;
      }
      // unavailable：报错并给出修复方向（不再提供切换后端入口）。
      const hint = result.staticallyDetectable
        ? ' Install the java-debug bundle from Settings → LSP, then retry.'
        : ' Retry once the Java language server finishes importing the project.';
      failDebugSession({ projectId, message: `${result.message}${hint}` });
      return result;
    } finally {
      useDebugStore.getState().setLaunchingFor(projectId, false);
    }
  },
}));

// Java owns its replay semantics: the generic recipe dispatcher must not import
// this store (that would create a store -> replay -> store cycle).
registerJavaRecipeReplayer(async (recipe) => {
  await useJavaDebugStore
    .getState()
    .startJavaDebug(recipe.projectId, recipe.target, recipe.submissionKey ?? undefined);
});
