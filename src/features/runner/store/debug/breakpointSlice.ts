import {
  dapGetBreakpoints,
  dapGetBreakpointsMuted,
  dapSetBreakpoints,
  dapSetBreakpointsMuted,
} from '../../api/debugApi';
import type { BreakpointEntry, BreakpointSpec } from '../../types';

import { EMPTY_BP_ENTRIES, notifyError } from './shared';
import type { DebugBreakpointSlice, DebugSliceCreator } from './types';

/** 断点集合（`projectId → filePath → entries`，行号升序、`(line)` 唯一）。
 *  `enabled` 是 `(file, line)` 身份的属性位：禁用留模型、不进适配器载荷。 */
export const createBreakpointSlice: DebugSliceCreator<DebugBreakpointSlice> = (set, get) => ({
  breakpoints: {},
  breakpointsMuted: {},

  toggleBreakpoint: async (projectId, filePath, line) => {
    const current = get().getFileBreakpoints(projectId, filePath);
    const has = current.some((e) => e.line === line);
    const next: BreakpointEntry[] = has
      ? current.filter((e) => e.line !== line)
      : [...current, { line, enabled: true }].sort((a, b) => a.line - b.line);

    const projectBps = { ...(get().breakpoints[projectId] ?? {}) };
    if (next.length === 0) delete projectBps[filePath];
    else projectBps[filePath] = next;
    set({
      breakpoints: { ...get().breakpoints, [projectId]: projectBps },
    });

    try {
      await dapSetBreakpoints(projectId, filePath, next);
      // The backend fans the project intent out to every live session; adapter-specific
      // verified/remapped locations must not overwrite the project-level user intent.
    } catch (e) {
      // 存在性 toggle 维持不回滚（既有语义）——错误经通知暴露。
      notifyError(String(e));
    }
  },

  setBreakpointEnabled: async (projectId, filePath, line, enabled) => {
    const current = get().getFileBreakpoints(projectId, filePath);
    if (!current.some((e) => e.line === line)) return; // 缺行 no-op
    const next: BreakpointEntry[] = current
      .map((e) => (e.line === line ? { line, enabled } : e))
      .sort((a, b) => a.line - b.line);

    // 可写位（enabled）乐观更新；失败回滚（评审 P7，与 mute 同策略）。
    const projectBps = { ...(get().breakpoints[projectId] ?? {}) };
    projectBps[filePath] = next;
    set({
      breakpoints: { ...get().breakpoints, [projectId]: projectBps },
    });

    try {
      await dapSetBreakpoints(projectId, filePath, next);
      // Keep the optimistic project intent. Per-adapter verification is session-scoped.
    } catch (e) {
      const projectBps3 = { ...(get().breakpoints[projectId] ?? {}) };
      projectBps3[filePath] = [...current];
      set({
        breakpoints: { ...get().breakpoints, [projectId]: projectBps3 },
      });
      notifyError(String(e));
    }
  },

  removeBreakpoint: async (projectId, filePath, line) => {
    const current = get().getFileBreakpoints(projectId, filePath);
    if (!current.some((e) => e.line === line)) return;
    await get().toggleBreakpoint(projectId, filePath, line);
  },

  setBreakpointsMuted: async (projectId, muted) => {
    const prev = get().breakpointsMuted[projectId] ?? false;
    if (prev === muted) return;
    // 乐观更新；entries 不动（D8：叠加态，不改单个位）。
    set({
      breakpointsMuted: { ...get().breakpointsMuted, [projectId]: muted },
    });
    try {
      await dapSetBreakpointsMuted(projectId, muted);
    } catch (e) {
      // 失败回滚（评审 P7）
      set({
        breakpointsMuted: { ...get().breakpointsMuted, [projectId]: prev },
      });
      notifyError(String(e));
    }
  },

  loadBreakpoints: async (projectId) => {
    try {
      const [list, muted] = await Promise.all([
        dapGetBreakpoints(projectId),
        dapGetBreakpointsMuted(projectId),
      ]);
      const remote: Record<string, BreakpointEntry[]> = {};
      for (const b of list) {
        (remote[b.filePath] ??= []).push({ line: b.line, enabled: b.enabled ?? true });
      }
      for (const entries of Object.values(remote)) {
        entries.sort((a, b) => a.line - b.line);
      }
      // Disk is source of truth on load (survives restart)
      set({
        breakpoints: { ...get().breakpoints, [projectId]: remote },
        breakpointsMuted: { ...get().breakpointsMuted, [projectId]: muted },
      });
    } catch {
      // keep local
    }
  },

  getFileBreakpoints: (projectId, filePath) => {
    return get().breakpoints[projectId]?.[filePath] ?? EMPTY_BP_ENTRIES;
  },

  listAllBreakpoints: (projectId) => {
    const map = get().breakpoints[projectId] ?? {};
    const out: BreakpointSpec[] = [];
    for (const [filePath, entries] of Object.entries(map)) {
      for (const e of entries) {
        out.push({ filePath, line: e.line, enabled: e.enabled });
      }
    }
    out.sort((a, b) => a.filePath.localeCompare(b.filePath) || a.line - b.line);
    return out;
  },

  breakpointCount: (projectId) => {
    if (!projectId) return 0;
    const map = get().breakpoints[projectId] ?? {};
    let n = 0;
    for (const entries of Object.values(map)) n += entries.length;
    return n;
  },
});
