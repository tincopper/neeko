/**
 * 外部根快照 store：后端 `lsp_external_roots` 的前端消费面（子任务 1 命令 / 子任务 2 消费）。
 *
 * 按 `(projectPath, languageId)` 分桶缓存快照（与后端注册表分桶键同构），懒加载：
 * - `ensure` 首次调用拉取，进行中请求去重；失败不缓存（下次可重试）并返回 null；
 * - `classify` 按**最长前缀**在可用根/依赖条目中定位文件来源（仅展示用 origin，不参与
 *   文件身份，红线 12）；包含判定走 fileRef 边界函数 `relativeToRootOrNull`；
 * - `unavailableHint` 给失败通知提供可操作提示（如 Rust 缺 rust-src）。
 *
 * 拿不到快照（探测失败 / 语言未声明探针）时全部调用方都按「无 origin」降级，不阻塞打开。
 */
import { create } from 'zustand';

import type { FileOrigin } from '@/shared/types';
import { relativeToRootOrNull } from '@/shared/utils/fileRef';

import { lspGetExternalRoots } from '../api/lspApi';
import type { LspExternalRootDto, LspExternalRootSnapshotDto } from '../api/lspApiTypes';

/** 分桶键：用 NUL 分隔避免路径/语言中的普通字符造成拼接碰撞。 */
function bucketKey(projectPath: string, languageId: string): string {
  return `${projectPath}\u0000${languageId}`;
}

/** 进行中的拉取（模块级，不入 store 状态：promise 不是可序列化状态）。 */
const inflight = new Map<string, Promise<LspExternalRootSnapshotDto | null>>();

interface ExternalRootsState {
  snapshots: Record<string, LspExternalRootSnapshotDto>;
  /** 取快照（缓存命中直接返回；否则拉取并缓存；失败吞掉返回 null）。 */
  ensure: (projectPath: string, languageId: string) => Promise<LspExternalRootSnapshotDto | null>;
  /**
   * 强制重新探测（`force=true`）：装好缺失工具链（如 `rustup component add rust-src`）
   * 或换 SDK 后由用户显式触发，成功后替换同桶快照。
   */
  refresh: (projectPath: string, languageId: string) => Promise<LspExternalRootSnapshotDto | null>;
  /** 同步读已缓存快照（未加载过返回 null）。 */
  getSnapshot: (projectPath: string, languageId: string) => LspExternalRootSnapshotDto | null;
  /** 文件路径 → 来源标识（最长前缀命中可用根/条目；jdt 虚拟目标回退 Archive 根）。 */
  classify: (projectPath: string, languageId: string, filePath: string) => FileOrigin | null;
  /** 同语言不可用根的可操作提示（无则 null）。 */
  unavailableHint: (projectPath: string, languageId: string) => string | null;
  /** 清空缓存与在途请求（测试用 / 项目移除）。 */
  reset: () => void;
}

export const useExternalRootsStore = create<ExternalRootsState>((set, get) => ({
  snapshots: {},

  ensure: async (projectPath, languageId) => {
    if (!projectPath || !languageId) return null;
    const key = bucketKey(projectPath, languageId);
    const cached = get().snapshots[key];
    if (cached) return cached;
    const pending = inflight.get(key);
    if (pending) return pending;

    // try/catch 罩住同步抛错（如 IPC 桥未就绪时 `invoke(...).catch` 直接抛），
    // 保证 ensure 永不抛出——调用方（导航/打开）不能因探测失败而打不开文件。
    let request: Promise<LspExternalRootSnapshotDto | null>;
    try {
      request = lspGetExternalRoots(projectPath, languageId)
        .then((snapshot) => {
          inflight.delete(key);
          const normalized = snapshot ?? null;
          if (normalized) {
            set((state) => ({ snapshots: { ...state.snapshots, [key]: normalized } }));
          }
          return normalized;
        })
        .catch(() => {
          // 失败不缓存：下次打开/跳转可重试；调用方拿 null 走 origin 缺省降级。
          inflight.delete(key);
          return null;
        });
    } catch {
      inflight.delete(key);
      return null;
    }
    inflight.set(key, request);
    return request;
  },

  refresh: async (projectPath, languageId) => {
    if (!projectPath || !languageId) return null;
    const key = bucketKey(projectPath, languageId);
    try {
      const snapshot = await lspGetExternalRoots(projectPath, languageId, true);
      if (!snapshot) return null;
      set((state) => ({ snapshots: { ...state.snapshots, [key]: snapshot } }));
      return snapshot;
    } catch {
      // 重探失败保留旧快照（不可用根仍在树里，用户可再试）。
      return null;
    }
  },

  getSnapshot: (projectPath, languageId) =>
    get().snapshots[bucketKey(projectPath, languageId)] ?? null,

  classify: (projectPath, languageId, filePath) => {
    const snapshot = get().snapshots[bucketKey(projectPath, languageId)];
    if (!snapshot) return null;
    const candidates = [...snapshot.roots, ...snapshot.entries].filter((r) => r.available);
    let best: LspExternalRootDto | null = null;
    for (const candidate of candidates) {
      // 包含判定走 fileRef 边界函数（红线 12：不自造前缀/拼接归一）。
      if (relativeToRootOrNull(candidate.path, filePath) === null) continue;
      if (!best || candidate.path.length > best.path.length) best = candidate;
    }
    if (best) {
      return { kind: best.kind, label: best.label, rootPath: best.path };
    }
    // jdt:// 虚拟目标没有文件系统路径：归到同语言快照里可用的 Archive 根（JDK Sources）。
    if (filePath.startsWith('jdt:')) {
      const archive = candidates.find((c) => c.kind === 'archive');
      if (archive) {
        return { kind: archive.kind, label: archive.label, rootPath: archive.path };
      }
    }
    return null;
  },

  unavailableHint: (projectPath, languageId) => {
    const snapshot = get().snapshots[bucketKey(projectPath, languageId)];
    if (!snapshot) return null;
    return snapshot.roots.find((r) => !r.available && r.hint)?.hint ?? null;
  },

  reset: () => {
    inflight.clear();
    set({ snapshots: {} });
  },
}));
