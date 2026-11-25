import { dapEvaluate, dapStackTrace, dapVariables } from '../../api/debugApi';
import { ensureStopSourceTab } from '../../navigate';
import { pickStopFrame } from '../../stackFrames';
import { buildStopLocation } from '../../stopLocation';
import type { DapSessionInfo, StackFrameDto } from '../../types';

import { isLiveSession, logDebugStackError, notifyError, patchSessionRecord } from './shared';
import { isSameGeneration, nextGeneration, stopContextUnchanged } from './stopGeneration';
import type { DebugSliceCreator, DebugStackSlice } from './types';

const STACK_RETRY_DELAY_MS = 150;

export const createStackSlice: DebugSliceCreator<DebugStackSlice> = (set, get) => {
  const selectedId = (explicit?: string): string | null => {
    if (explicit && get().sessionsById[explicit]) return explicit;
    return Object.values(get().selectedSessionIdByProject).find(Boolean) ?? null;
  };

  const liveRecord = (sessionId?: string) => {
    const id = selectedId(sessionId);
    const record = id ? get().sessionsById[id] : null;
    return record && isLiveSession(record.info) ? record : null;
  };

  const isCurrent = (sessionId: string, generation: { sessionId: string; seq: number }) =>
    !!get().sessionsById[sessionId] &&
    isSameGeneration(get().sessionsById[sessionId].generation, generation);

  const ensureSourceVisible = (
    frame: StackFrameDto,
    session: DapSessionInfo,
    sessionId: string,
    current: () => boolean,
  ) => {
    void ensureStopSourceTab(
      {
        projectId: session.projectId,
        projectPath: session.projectPath,
        frame,
        sessionId,
        isCurrent: current,
      },
      (message) => get().pushSessionConsole(sessionId, 'err', message),
    );
  };

  return {
    beginStop: (sessionId) => {
      const generation = nextGeneration(sessionId);
      const record = get().sessionsById[sessionId];
      if (record) set(patchSessionRecord(get(), sessionId, { generation }));
      return generation;
    },

    refreshStackAndVars: async (explicitSessionId) => {
      const record = liveRecord(explicitSessionId);
      if (!record) return;
      const sessionId = record.info.sessionId;
      const generation = get().beginStop(sessionId);
      const applyStop = async (frames: StackFrameDto[]) => {
        if (!isCurrent(sessionId, generation)) return;
        const current = get().sessionsById[sessionId];
        if (!current) return;
        if (!frames.length) {
          set(
            patchSessionRecord(get(), sessionId, {
              frames: [],
              variables: [],
              selectedFrameId: null,
              location: null,
              locationSeq: current.locationSeq + 1,
            }),
          );
          return;
        }
        const nav = pickStopFrame(frames) ?? frames[0];
        const location = buildStopLocation(nav, current.info.projectPath);
        set(
          patchSessionRecord(get(), sessionId, {
            frames,
            selectedFrameId: nav.id,
            location,
            locationSeq: current.locationSeq + 1,
            childrenByRef: {},
            expandedRefs: {},
            loadingRefs: {},
            varErrors: {},
          }),
        );
        ensureSourceVisible(nav, current.info, sessionId, () => isCurrent(sessionId, generation));
        try {
          const variables = await dapVariables(sessionId, nav.id);
          const latest = get().sessionsById[sessionId];
          if (!latest || !isCurrent(sessionId, generation) || latest.selectedFrameId !== nav.id)
            return;
          set(patchSessionRecord(get(), sessionId, { variables }));
        } catch (error) {
          if (isCurrent(sessionId, generation)) logDebugStackError(String(error));
        }
      };
      try {
        await applyStop(await dapStackTrace(sessionId));
      } catch (error) {
        logDebugStackError(String(error));
        await new Promise((resolve) => setTimeout(resolve, STACK_RETRY_DELAY_MS));
        if (!isCurrent(sessionId, generation)) return;
        try {
          await applyStop(await dapStackTrace(sessionId));
        } catch (retryError) {
          if (isCurrent(sessionId, generation))
            get().pushSessionConsole(sessionId, 'err', String(retryError));
        }
      }
    },

    selectFrame: async (frameId, explicitSessionId) => {
      const record = liveRecord(explicitSessionId);
      if (!record) return;
      const sessionId = record.info.sessionId;
      const frame = record.frames.find((item) => item.id === frameId);
      if (!frame) return;
      const capturedGeneration = record.generation;
      set(
        patchSessionRecord(get(), sessionId, {
          selectedFrameId: frameId,
          location: buildStopLocation(frame, record.info.projectPath),
          locationSeq: record.locationSeq + 1,
          childrenByRef: {},
          expandedRefs: {},
          loadingRefs: {},
          varErrors: {},
        }),
      );
      ensureSourceVisible(frame, record.info, sessionId, () => {
        const latest = get().sessionsById[sessionId];
        return (
          !!latest &&
          latest.selectedFrameId === frameId &&
          stopContextUnchanged(latest.generation, capturedGeneration)
        );
      });
      try {
        const variables = await dapVariables(sessionId, frameId);
        const latest = get().sessionsById[sessionId];
        if (
          !latest ||
          !isLiveSession(latest.info) ||
          latest.selectedFrameId !== frameId ||
          !stopContextUnchanged(latest.generation, capturedGeneration)
        )
          return;
        set(patchSessionRecord(get(), sessionId, { variables }));
      } catch (error) {
        notifyError(String(error));
      }
    },

    evaluate: async (expression, explicitSessionId) => {
      const record = liveRecord(explicitSessionId);
      if (!record) return;
      const sessionId = record.info.sessionId;
      get().pushSessionConsole(sessionId, 'in', expression);
      try {
        const result = await dapEvaluate(sessionId, expression, record.selectedFrameId);
        if (get().sessionsById[sessionId])
          get().pushSessionConsole(sessionId, 'out', result || '(no result)');
      } catch (error) {
        get().pushSessionConsole(sessionId, 'err', String(error));
      }
    },
  };
};
