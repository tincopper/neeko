/**
 * Java 专属调试会话状态与动作（**语言会话记忆**，方案 B 阶段 4）。
 *
 * 从通用 `debugStore` 迁出：这些字段/动作只服务 Java（`backendLabel` / `zeroTestReported` /
 * `hostFallbackProjects` + attach 与 JDTLS 两条启动路径），留在通用 store 里会让「通用层不认识
 * 任何语言」这条约束失效（且 `startJavaAttach` 里的 `type: 'java'` 就是护栏 1 的违规点）。
 *
 * 通用会话/面板/console 仍归 [`useDebugStore`]（唯一写入方），本 store 通过它的公开方法落库
 * （`startWithConfig` / `attachSession` / `setPanelError` / `resetSession`），不直接改其 state
 * —— 以保留面板互斥等既有语义。
 */
import { create } from 'zustand';

import { useNotificationStore } from '@/shared/store/notificationStore';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import { debugJavaAttach, debugJavaStart } from '../api/debugApi';
import { activeWorkspaceRoot } from '../exec/context';
import { failDebugSession } from '../exec/debugConsole';
import type {
  DapSessionInfo,
  JavaBackendLabel,
  JavaDebugStartResult,
  JavaJdtlsTarget,
  LaunchConfig,
} from '../types';

import { useDebugStore } from './debugStore';

interface JavaDebugState {
  /** Java 后端能力标签按 DAP session 身份保存。 */
  backendLabelBySession: Record<string, JavaBackendLabel>;
  /** 零用例终态闩锁按 DAP session 身份保存。 */
  zeroTestReportedBySession: Record<string, true>;
  /** 尚未拿到 DAP session ID 的 Java 启动能力标签。 */
  pendingBackendLabelByProject: Record<string, JavaBackendLabel>;
  /**
   * 用户**显式确认**过降级到 host 的项目（仅内存 = 仅本项目会话）。
   *
   * 记住它可避免每次点 Debug 都被问一次；「重试 JDTLS」清除该记忆。刻意**不写全局配置**
   * （design §2.5：一次临时选择不应固化成长期配置）。
   */
  hostFallbackProjects: string[];
  /** 设置 pending project 标签，拿到 session ID 后立即绑定到该 session。 */
  setBackendLabel: (projectId: ProjectId, label: JavaBackendLabel | null) => void;
  backendLabelForSession: (sessionId: string | null) => JavaBackendLabel | null;
  bindSessionBackend: (projectId: ProjectId, sessionId: string, label?: JavaBackendLabel) => void;
  /** 记住/清除「本项目已确认降级到 host」。 */
  markHostFallback: (projectId: ProjectId) => void;
  clearHostFallback: (projectId: ProjectId) => void;
  /** 本项目是否已确认降级（供 dispatch 跳过 B' 探测）。 */
  isHostFallback: (projectId: ProjectId) => boolean;
  /** 移除单个 session 的语言态；不影响其他 Java session。 */
  resetSession: (sessionId?: string) => void;
  /** 「零用例即终止」的 session-local 闩锁。 */
  hasZeroTestReported: (sessionId: string) => boolean;
  markZeroTestReported: (sessionId: string) => void;
  /**
   * Java attach-first（J3）：后端单条命令 spawn 测试 JVM（jdwp suspend=y）→ 解析端口 →
   * JavaAdapter attach 会话。`command` 为 `buildJavaDebugCommand` 产物；`classpath` 供 host
   * 解析第三方库 / JDK 源码。
   */
  startJavaAttach: (
    projectId: ProjectId,
    command: string,
    cwd: string,
    /** 完整会话显示名（含包/类前缀；由语言模块产出）。 */
    sessionLabel: string,
    classpath: string[],
    /** 会话发起源文件（点 Debug 的那个文件）；切换会话时用作无帧回退目标。 */
    originSource?: string | null,
  ) => Promise<void>;
  /**
   * B'（JDTLS 后端）：能力探测 → 直连 JDTLS 内 DAP 端口 → `launch`（三态原样返回）。
   * `undefined` = 被在途启动链拦截（评审 P3 互斥位），调用方视同无事发生。
   */
  startJavaDebug: (
    projectId: ProjectId,
    target: JavaJdtlsTarget,
  ) => Promise<JavaDebugStartResult | undefined>;
}

/** info/error 级通知（warming 需要非错误提示）。 */
function notify(type: 'info' | 'error', message: string) {
  useNotificationStore
    .getState()
    .addNotification({ type: type === 'info' ? 'info' : 'error', title: 'Debug', message });
}

export const useJavaDebugStore = create<JavaDebugState>((set, get) => ({
  backendLabelBySession: {},
  zeroTestReportedBySession: {},
  pendingBackendLabelByProject: {},
  hostFallbackProjects: [],

  setBackendLabel: (projectId, label) =>
    set((state) => {
      const pendingBackendLabelByProject = { ...state.pendingBackendLabelByProject };
      if (label === null) delete pendingBackendLabelByProject[projectId];
      else pendingBackendLabelByProject[projectId] = label;
      return { pendingBackendLabelByProject };
    }),

  backendLabelForSession: (sessionId) =>
    sessionId ? (get().backendLabelBySession[sessionId] ?? null) : null,

  bindSessionBackend: (projectId, sessionId, explicitLabel) =>
    set((state) => {
      const label = explicitLabel ?? state.pendingBackendLabelByProject[projectId];
      const pendingBackendLabelByProject = { ...state.pendingBackendLabelByProject };
      delete pendingBackendLabelByProject[projectId];
      return {
        backendLabelBySession: label
          ? { ...state.backendLabelBySession, [sessionId]: label }
          : state.backendLabelBySession,
        pendingBackendLabelByProject,
      };
    }),

  markHostFallback: (projectId) =>
    set((state) => ({
      hostFallbackProjects: state.hostFallbackProjects.includes(projectId)
        ? state.hostFallbackProjects
        : [...state.hostFallbackProjects, projectId],
    })),

  clearHostFallback: (projectId) =>
    set((state) => ({
      hostFallbackProjects: state.hostFallbackProjects.filter((id) => id !== projectId),
    })),

  isHostFallback: (projectId) => get().hostFallbackProjects.includes(projectId),

  resetSession: (sessionId) => {
    if (!sessionId) return;
    set((state) => {
      const backendLabelBySession = { ...state.backendLabelBySession };
      const zeroTestReportedBySession = { ...state.zeroTestReportedBySession };
      delete backendLabelBySession[sessionId];
      delete zeroTestReportedBySession[sessionId];
      return { backendLabelBySession, zeroTestReportedBySession };
    });
  },

  hasZeroTestReported: (sessionId) => !!get().zeroTestReportedBySession[sessionId],

  markZeroTestReported: (sessionId) =>
    set((state) => ({
      zeroTestReportedBySession: { ...state.zeroTestReportedBySession, [sessionId]: true },
    })),

  startJavaAttach: async (projectId, command, cwd, sessionLabel, classpath, originSource) => {
    const debug = useDebugStore.getState();
    debug.beginLaunch(projectId);
    debug.pushLaunchConsole(projectId, 'sys', `$ ${command}`);
    const config: LaunchConfig = {
      name: sessionLabel,
      type: 'java',
      request: 'attach',
      cwd,
      stopOnEntry: false,
    };
    // `reset: false`：本方法已自行复位（顺序见上），避免 store 再次清空刚回显的命令。
    get().setBackendLabel(projectId, get().isHostFallback(projectId) ? 'host (fallback)' : 'host');
    const session = await debug.startWithConfig(projectId, config, {
      reset: false,
      originSource,
      starter: () =>
        debugJavaAttach(projectId, activeWorkspaceRoot(projectId), {
          command,
          cwd,
          testName: sessionLabel,
          classpath,
        }),
    });
    if (!session) return;
    get().bindSessionBackend(projectId, session.sessionId);
    debug.completeLaunch(projectId, session.sessionId);
    useDebugStore.getState().setLastLaunch(
      {
        projectId,
        label: config.name,
        replay: () =>
          get().startJavaAttach(projectId, command, cwd, sessionLabel, classpath, originSource),
      },
      session.sessionId,
    );
  },

  startJavaDebug: async (projectId, target) => {
    // 互斥位：JDTLS 是独立链（不经过 startWithConfig），自行 check+set+finally（评审 P3）。
    if (useDebugStore.getState().launchingProjects[projectId]) return;
    useDebugStore.getState().setLaunchingFor(projectId, true);
    try {
      const debug = useDebugStore.getState();
      debug.beginLaunch(projectId);
      debug.pushLaunchConsole(projectId, 'sys', `JDTLS backend: probing ${target.probeClass} …`);
      const result = await debugJavaStart(projectId, activeWorkspaceRoot(projectId), target);
      if (result.kind === 'session') {
        const session: DapSessionInfo = result.session;
        debug.attachSession(session, target.originSource ?? null);
        get().bindSessionBackend(projectId, session.sessionId, 'jdtls');
        debug.completeLaunch(projectId, session.sessionId);
        debug.pushSessionConsole(
          session.sessionId,
          'sys',
          `Started: ${session.configName} (${session.status})`,
        );
        // 登记 Rerun 意图（重放 = 重新走 JDTLS 链；仅成功启动后登记，失败不覆盖）。
        useDebugStore.getState().setLastLaunch(
          {
            projectId,
            label: target.testName,
            replay: async () => {
              await get().startJavaDebug(projectId, target);
            },
          },
          session.sessionId,
        );
        return result;
      }
      if (result.kind === 'warming') {
        // 探测**立即返回**（无挂起调用 → 无可取消的 loading）；重试 = 再点一次 Debug。
        const msg = `JDTLS backend is warming up: ${result.detail}. Click Debug again to retry.`;
        notify('info', msg);
        debug.pushLaunchConsole(projectId, 'sys', msg);
        debug.openPanel(projectId, 'console');
        return result;
      }
      // unavailable：报错 + 显式切换入口（绝不自动换成 host）。
      const hint = result.staticallyDetectable
        ? ' Switch to the host backend (dap.javaBackend = "host") to debug anyway (limited: no expression evaluation).'
        : ' Retry once the Java language server is ready, or switch to the host backend (dap.javaBackend = "host").';
      const msg = `${result.message}${hint}`;
      failDebugSession({ projectId, message: msg });
      return result;
    } finally {
      useDebugStore.getState().setLaunchingFor(projectId, false);
    }
  },
}));
