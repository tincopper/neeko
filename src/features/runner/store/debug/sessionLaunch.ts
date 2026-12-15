import { useProjectStore } from '@/shared/store/projectStore';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import { dapCheckAdapter } from '../../api/debugApi';
import { ensureStopSourceTab } from '../../navigate';
import type { DapSessionInfo, LaunchConfig, StackFrameDto } from '../../types';
import { languageHooks } from '../languageHooks';

import { createSessionRecord } from './sessionRecord';
import { selectedSessionIdForProject } from './sessionSelectors';
import { notifyError, patchSessionRecord } from './shared';
import type { DebugLaunchIntent, DebugSessionRecord, DebugStore } from './types';

/** 目标 session：显式传入且存在则用它，否则回退到该项目当前选择。 */
export function targetId(
  state: Pick<DebugStore, 'selectedSessionIdByProject' | 'sessionsById'>,
  projectId: ProjectId | null,
  explicit?: string,
): string | null {
  if (explicit && state.sessionsById[explicit]) return explicit;
  return selectedSessionIdForProject(state, projectId);
}

/**
 * **无参**动作（title bar 的 Stop/Continue、面板清错误）的目标解析 —— 唯一实现。
 *
 * 三个动作此前各写一套回退，结果两套是错的：
 * - `stop(sessionId?)` 先由 sessionId 反查 projectId，缺参时 projectId 恒 null ⇒ 恒不动作
 *   （title bar 的 Stop 点了没反应）；
 * - `control(action, sessionId?)` 取 `selectedSessionIdByProject` 里**任意项目**的第一个值
 *   ⇒ 本项目无选择时会把 continue/pause 发给别的项目的会话；
 * - `clearError(sessionId?)` 缺参时直接 no-op。
 *
 * 判据：缺参时目标 = **当前激活项目**的选中 session。没有激活项目就返回 null ——
 * 「不知道发给谁」必须是不动作，而不是猜一个（红线 17：不要用别人的选择补自己的空缺）。
 */
export function activeTargetId(
  state: Pick<DebugStore, 'selectedSessionIdByProject' | 'sessionsById'>,
  explicit?: string,
): string | null {
  const activeProjectId = useProjectStore.getState().activeProject?.id ?? null;
  return targetId(state, activeProjectId, explicit);
}

/**
 * 合成帧的 id：**负数**，保证与任何 DAP 帧 id（恒 > 0）不相交。
 *
 * 合成帧只用于「打开哪个源码文件」，不代表可选中帧 —— 若有人拿它去
 * `selectFrame(SYNTHETIC_FRAME_ID)` 会因找不到帧而 no-op，这是有意的安全失败。
 */
const SYNTHETIC_FRAME_ID = -1;

/**
 * 切换会话时要带到前台的「位置载体」：真实帧优先，否则由发起源文件合成一个。
 *
 * `ensureStopSourceTab` 的输入是栈帧（它回答「要打开什么源码」），而运行中的 main
 * 会话根本没有帧。这里把 `originSource` 合成为第 1 行的帧 —— 只为复用同一条 tab
 * 生命周期，不代表「有一个停点」。合成帧不带行号信息，故 `useDebugStopReveal` 不会
 * 因此把光标放错行（它只认 `location`）。
 */
function revealFrameOf(record: DebugSessionRecord): StackFrameDto | null {
  if (record.frames.length > 0) {
    return record.frames.find((item) => item.id === record.selectedFrameId) ?? record.frames[0];
  }
  if (!record.originSource) return null;
  return {
    id: SYNTHETIC_FRAME_ID,
    name: record.info.configName,
    sourcePath: record.originSource,
    line: 1,
    column: 0,
  };
}

/**
 * 会话注册 / 选择与启动编排。
 *
 * 从 `sessionSlice` 抽出：这些动作只服务「启动一条新会话」这一件事，且都不持有
 * slice 自己的 state —— 让 session 生命周期 slice 专注 stop/control/rerun 与终态。
 */
export function createSessionLaunch(
  set: (patch: Partial<DebugStore>) => void,
  get: () => DebugStore,
) {
  const registerSession = (
    info: DapSessionInfo,
    select = true,
    originSource?: string | null,
    /** 面板语义：新会话（启动 / attach）= `beginFlow`；回放既有会话（`loadConfigs` 回填）= `openPanel`（尊重否决位）。 */
    panelFlow: 'beginFlow' | 'openPanel' = 'beginFlow',
  ) => {
    const existing = get().sessionsById[info.sessionId];
    const record = existing
      ? {
          ...existing,
          info: { ...existing.info, ...info },
          ...(originSource ? { originSource } : {}),
        }
      : { ...createSessionRecord(info), ...(originSource ? { originSource } : {}) };
    set({
      sessionsById: { ...get().sessionsById, [info.sessionId]: record },
      ...(select
        ? {
            selectedSessionIdByProject: {
              ...get().selectedSessionIdByProject,
              [info.projectId]: info.sessionId,
            },
          }
        : {}),
    });
    // 记到**会话所属项目**的槽位（后台项目的事件不得抢当前视图）：显式传 `info.projectId`，
    // 不是「当前 UI 的项目」。面板语义由调用方声明：只有新起点（用户刚发起调试 / attach）
    // 才能走 `beginFlow`；回填既有会话是回放，必须走 `openPanel`，否则会解除用户手动
    // 关闭面板时写下的否决位（切项目回来面板自动弹回）。
    get()[panelFlow](info.projectId);
    return record;
  };

  /**
   * 切换选中 session 时把它的源码带到前台。
   *
   * 只切 store 投影会让编辑器停在旧 session 的文件上（用户看到「session 变了、代码没变」）。
   * 这里复用停点链的 tab 生命周期（`ensureStopSourceTab`），落地许可 = 选择仍是该 session；
   * 光标与黄线仍由 `useStopLocation` / `useDebugStopReveal` 派生，本函数不写跳转目标。
   *
   * 目标文件两级：
   * 1. **有帧**（已停在断点）→ 当前帧的源码 —— 用户要看的就是停住的那一行；
   * 2. **无帧**（main 会话 `stopOnEntry: false`，运行中永远没有帧）→ 会话的
   *    `originSource`（发起调试的那个文件）。缺这一级时切到 main 会话「什么都不发生」，
   *    正是「main 的 debug 会话切换不了代码文件」的成因。
   */
  const revealSessionSource = (sessionId: string) => {
    const record = get().sessionsById[sessionId];
    if (!record) return;
    const frame = revealFrameOf(record);
    if (!frame) return;
    const { projectId } = record.info;
    void ensureStopSourceTab(
      {
        projectId,
        projectPath: record.info.projectPath,
        frame,
        sessionId,
        isCurrent: () => get().selectedSessionIdByProject[projectId] === sessionId,
      },
      (message) => get().pushSessionConsole(sessionId, 'err', message),
    );
  };

  const selectSession = (sessionId: string) => {
    const record = get().sessionsById[sessionId];
    if (!record) return;
    set({
      selectedSessionIdByProject: {
        ...get().selectedSessionIdByProject,
        [record.info.projectId]: sessionId,
      },
    });
    revealSessionSource(sessionId);
  };

  /** Adapter 门控 + 会话建立 + 面板/console 接线；失败时落项目诊断并 rethrow。 */
  const launchSession = async (
    projectId: ProjectId,
    config: LaunchConfig,
    starter: () => Promise<DapSessionInfo>,
    originSource?: string | null,
  ): Promise<DapSessionInfo> => {
    const languageHook = languageHooks()?.adapterHookFor(config.type) ?? null;
    const skipAdapterGate =
      (await languageHook?.debugHooks?.skipAdapterGate?.(config.type)) ?? false;
    const available = skipAdapterGate || (await dapCheckAdapter(projectId, config.type));
    if (!available) {
      const hint =
        languageHook?.debugHooks?.adapterHint() ??
        'Install a supported debug adapter and ensure it is on PATH';
      const message = `Debug adapter for type "${config.type}" not found. ${hint}`;
      get().pushLaunchConsole(projectId, 'err', message);
      set({ projectErrors: { ...get().projectErrors, [projectId]: message } });
      get().beginFlow(projectId, 'console');
      notifyError(message);
      throw new Error(message);
    }
    if (config.preLaunchTask?.trim())
      get().pushLaunchConsole(projectId, 'sys', `preLaunchTask: ${config.preLaunchTask}`);
    get().pushLaunchConsole(projectId, 'sys', `Starting: ${config.name}…`);
    const info = await starter();
    registerSession(info, true, originSource);
    get().completeLaunch(projectId, info.sessionId);
    get().pushSessionConsole(info.sessionId, 'sys', `Started: ${info.configName} (${info.status})`);
    if (info.status === 'stopped' || info.status === 'starting')
      void get().refreshStackAndVars(info.sessionId);
    return info;
  };

  /** 成功启动后记录 Rerun 意图（唯一写入点）：快照 config 避引用漂移。 */
  const setIntent = (
    sessionId: string,
    config: LaunchConfig,
    starter?: () => Promise<DapSessionInfo>,
  ) => {
    const snapshot = { ...config };
    const intent: DebugLaunchIntent = {
      projectId: get().sessionsById[sessionId]?.info.projectId ?? ('' as ProjectId),
      label: config.name,
      replay: async () => {
        await get().startWithConfig(
          get().sessionsById[sessionId]?.info.projectId ?? ('' as ProjectId),
          snapshot,
          starter ? { starter, reset: true } : { reset: true },
        );
      },
    };
    if (get().sessionsById[sessionId]) {
      set(patchSessionRecord(get(), sessionId, { lastLaunch: intent }));
    }
  };

  return { registerSession, selectSession, launchSession, setIntent };
}
