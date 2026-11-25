import { dapVariablesByReference } from '../../api/debugApi';

import { isLiveSession, patchSessionRecord } from './shared';
import type { DebugSliceCreator, DebugVariableSlice } from './types';

export const createVariableSlice: DebugSliceCreator<DebugVariableSlice> = (set, get) => ({
  toggleVariableExpand: async (ref, explicitSessionId) => {
    const id =
      explicitSessionId ?? Object.values(get().selectedSessionIdByProject).find(Boolean) ?? null;
    const record = id ? get().sessionsById[id] : null;
    if (!id || !record || !isLiveSession(record.info) || ref <= 0) return;
    const generation = record.generation;
    if (record.expandedRefs[ref]) {
      set(
        patchSessionRecord(get(), id, { expandedRefs: { ...record.expandedRefs, [ref]: false } }),
      );
      return;
    }
    if (record.childrenByRef[ref]) {
      set(patchSessionRecord(get(), id, { expandedRefs: { ...record.expandedRefs, [ref]: true } }));
      return;
    }
    const varErrors = { ...record.varErrors };
    delete varErrors[ref];
    set(
      patchSessionRecord(get(), id, {
        expandedRefs: { ...record.expandedRefs, [ref]: true },
        loadingRefs: { ...record.loadingRefs, [ref]: true },
        varErrors,
      }),
    );
    try {
      const children = await dapVariablesByReference(id, ref);
      const latest = get().sessionsById[id];
      if (!latest || !isLiveSession(latest.info) || latest.generation !== generation) return;
      set(
        patchSessionRecord(get(), id, {
          childrenByRef: { ...latest.childrenByRef, [ref]: children },
          loadingRefs: { ...latest.loadingRefs, [ref]: false },
        }),
      );
    } catch (error) {
      const latest = get().sessionsById[id];
      if (!latest || latest.generation !== generation) return;
      set(
        patchSessionRecord(get(), id, {
          expandedRefs: { ...latest.expandedRefs, [ref]: false },
          loadingRefs: { ...latest.loadingRefs, [ref]: false },
          varErrors: { ...latest.varErrors, [ref]: String(error).replace(/^Error:\s*/, '') },
        }),
      );
    }
  },
});
